import {
  type BreakingChangeDetail,
  type CanonicalSurveyExport,
  type DeployApplyRequest,
  type DeployApplyResult,
  type DeployedSurveyState,
  type GitAuditEntry,
  type LintIssue,
  type LintReport,
  type ModifiedQuestionDiff,
  type QuestionFieldChange,
  type SurveyBranchRule,
  type SurveyDiffResult,
  SurveyGitOpsError,
  type SurveyQuestion,
  type SurveyQuestionType,
  type SurveySpec,
  type ValidationResult,
} from "./types";

const END_TARGET = "__END__";

const VALID_QUESTION_TYPES: ReadonlySet<string> = new Set([
  "text",
  "single_choice",
  "multi_choice",
  "rating",
  "boolean",
  "number",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isQuestionType(value: unknown): value is SurveyQuestionType {
  return typeof value === "string" && VALID_QUESTION_TYPES.has(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function fnv1aHash(input: string): string {
  const high = fnv1a32(input, 0x811c9dc5);
  const low = fnv1a32(input, 0x84222325);
  return `fnv1a-${high}${low}`;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (!isRecord(value)) {
    return value;
  }
  const sortedKeys = Object.keys(value).toSorted((a, b) => a.localeCompare(b));
  const result: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const entry = value[key];
    if (entry !== undefined) {
      result[key] = canonicalizeValue(entry);
    }
  }
  return result;
}

export function serializeCanonicalSurvey(spec: SurveySpec): CanonicalSurveyExport {
  const canonicalObject = canonicalizeValue(spec);
  const canonicalJson = JSON.stringify(canonicalObject);
  const schemaHash = fnv1aHash(canonicalJson);
  return { canonicalJson, schemaHash };
}

export function deserializeCanonicalSurvey(rawJson: string): SurveySpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new SurveyGitOpsError("VALIDATION_FAILED", "Invalid JSON payload for canonical survey", 400);
  }
  const result = validateSurveySpec(parsed);
  if (!result.valid || !result.spec) {
    throw new SurveyGitOpsError(
      "VALIDATION_FAILED",
      "Deserialized survey failed schema validation",
      400,
      result.errors
    );
  }
  return result.spec;
}

function validateSingleBranch(
  entry: unknown,
  questionIndex: number,
  branchIndex: number,
  errors: string[]
): SurveyBranchRule | null {
  if (!isRecord(entry)) {
    errors.push(`questions[${questionIndex}].branches[${branchIndex}] must be an object`);
    return null;
  }
  const whenVal = entry["whenEquals"];
  const targetVal = entry["targetQuestionId"];
  const validWhen =
    typeof whenVal === "string" || typeof whenVal === "number" || typeof whenVal === "boolean";
  if (!validWhen) {
    errors.push(
      `questions[${questionIndex}].branches[${branchIndex}].whenEquals must be string, number, or boolean`
    );
    return null;
  }
  if (!isNonEmptyString(targetVal)) {
    errors.push(
      `questions[${questionIndex}].branches[${branchIndex}].targetQuestionId must be a non-empty string`
    );
    return null;
  }
  return { whenEquals: whenVal, targetQuestionId: targetVal };
}

function validateBranchRules(
  rawBranches: unknown,
  questionIndex: number,
  errors: string[]
): SurveyBranchRule[] | undefined {
  if (rawBranches === undefined) {
    return undefined;
  }
  if (!Array.isArray(rawBranches)) {
    errors.push(`questions[${questionIndex}].branches must be an array`);
    return undefined;
  }
  const branches: SurveyBranchRule[] = [];
  for (let i = 0; i < rawBranches.length; i += 1) {
    const validated = validateSingleBranch(rawBranches[i], questionIndex, i, errors);
    if (validated) {
      branches.push(validated);
    }
  }
  return branches;
}

function validateOptions(rawOptions: unknown, questionIndex: number, errors: string[]): string[] | undefined {
  if (rawOptions === undefined) {
    return undefined;
  }
  if (!Array.isArray(rawOptions)) {
    errors.push(`questions[${questionIndex}].options must be an array of strings`);
    return undefined;
  }
  const options: string[] = [];
  for (let i = 0; i < rawOptions.length; i += 1) {
    const item = rawOptions[i];
    if (typeof item !== "string") {
      errors.push(`questions[${questionIndex}].options[${i}] must be a string`);
      continue;
    }
    options.push(item);
  }
  return options;
}

function validateQuestionCoreFields(
  rawQuestion: Record<string, unknown>,
  index: number,
  errors: string[]
): Pick<SurveyQuestion, "id" | "type" | "label" | "required"> | null {
  const id = rawQuestion["id"];
  const type = rawQuestion["type"];
  const label = rawQuestion["label"];
  const required = rawQuestion["required"];

  if (!isNonEmptyString(id)) {
    errors.push(`questions[${index}].id must be a non-empty string`);
  }
  if (!isQuestionType(type)) {
    errors.push(`questions[${index}].type is invalid`);
  }
  if (typeof label !== "string") {
    errors.push(`questions[${index}].label must be a string`);
  }
  if (typeof required !== "boolean") {
    errors.push(`questions[${index}].required must be a boolean`);
  }

  if (
    !isNonEmptyString(id) ||
    !isQuestionType(type) ||
    typeof label !== "string" ||
    typeof required !== "boolean"
  ) {
    return null;
  }
  return { id, type, label, required };
}

function validateQuestion(rawQuestion: unknown, index: number, errors: string[]): SurveyQuestion | null {
  if (!isRecord(rawQuestion)) {
    errors.push(`questions[${index}] must be an object`);
    return null;
  }

  const core = validateQuestionCoreFields(rawQuestion, index, errors);
  const options = validateOptions(rawQuestion["options"], index, errors);
  const branches = validateBranchRules(rawQuestion["branches"], index, errors);
  const minVal = rawQuestion["min"];
  const maxVal = rawQuestion["max"];

  if (minVal !== undefined && typeof minVal !== "number") {
    errors.push(`questions[${index}].min must be a number`);
  }
  if (maxVal !== undefined && typeof maxVal !== "number") {
    errors.push(`questions[${index}].max must be a number`);
  }
  if (!core) {
    return null;
  }

  const question: SurveyQuestion = { ...core };
  if (options !== undefined) {
    question.options = options;
  }
  if (typeof minVal === "number") {
    question.min = minVal;
  }
  if (typeof maxVal === "number") {
    question.max = maxVal;
  }
  if (branches !== undefined) {
    question.branches = branches;
  }
  return question;
}

function validateMetadata(rawMetadata: unknown, errors: string[]): Record<string, string> | undefined {
  if (rawMetadata === undefined) {
    return undefined;
  }
  if (!isRecord(rawMetadata)) {
    errors.push("metadata must be a string record");
    return undefined;
  }
  const metadata: Record<string, string> = {};
  for (const key of Object.keys(rawMetadata)) {
    const val = rawMetadata[key];
    if (typeof val !== "string") {
      errors.push(`metadata.${key} must be a string`);
      continue;
    }
    metadata[key] = val;
  }
  return metadata;
}

function validateHeaderFields(
  input: Record<string, unknown>,
  errors: string[]
): Pick<SurveySpec, "schemaVersion" | "surveyId" | "title" | "description" | "locale"> | null {
  const schemaVersion = input["schemaVersion"];
  const surveyId = input["surveyId"];
  const title = input["title"];
  const description = input["description"];
  const locale = input["locale"];

  if (!isNonEmptyString(schemaVersion)) {
    errors.push("schemaVersion must be a non-empty string");
  }
  if (!isNonEmptyString(surveyId)) {
    errors.push("surveyId must be a non-empty string");
  }
  if (typeof title !== "string") {
    errors.push("title must be a string");
  }
  if (description !== undefined && typeof description !== "string") {
    errors.push("description must be a string");
  }
  if (locale !== undefined && typeof locale !== "string") {
    errors.push("locale must be a string");
  }

  if (!isNonEmptyString(schemaVersion) || !isNonEmptyString(surveyId) || typeof title !== "string") {
    return null;
  }

  const header: Pick<SurveySpec, "schemaVersion" | "surveyId" | "title" | "description" | "locale"> = {
    schemaVersion,
    surveyId,
    title,
  };
  if (typeof description === "string") {
    header.description = description;
  }
  if (typeof locale === "string") {
    header.locale = locale;
  }
  return header;
}

export function validateSurveySpec(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { valid: false, errors: ["Survey spec must be an object"] };
  }

  const header = validateHeaderFields(input, errors);
  const metadata = validateMetadata(input["metadata"], errors);
  const rawQuestions = input["questions"];
  const questions: SurveyQuestion[] = [];

  if (!Array.isArray(rawQuestions)) {
    errors.push("questions must be an array");
  } else {
    for (let i = 0; i < rawQuestions.length; i += 1) {
      const validated = validateQuestion(rawQuestions[i], i, errors);
      if (validated) {
        questions.push(validated);
      }
    }
  }

  if (errors.length > 0 || !header) {
    return { valid: false, errors };
  }

  const spec: SurveySpec = { ...header, questions };
  if (metadata !== undefined) {
    spec.metadata = metadata;
  }
  return { valid: true, errors: [], spec };
}

function collectBranchLintIssues(
  question: SurveyQuestion,
  knownIds: ReadonlySet<string>,
  issues: LintIssue[]
): void {
  if (!question.branches) {
    return;
  }
  for (const branch of question.branches) {
    const isEnd = branch.targetQuestionId === END_TARGET;
    const isValidOther = knownIds.has(branch.targetQuestionId) && branch.targetQuestionId !== question.id;
    if (!isEnd && !isValidOther) {
      issues.push({
        code: "INVALID_BRANCH_TARGET",
        severity: "error",
        questionId: question.id,
        message: `Question "${question.id}" has invalid branch target "${branch.targetQuestionId}"`,
      });
    }
  }
}

function collectQuestionLintIssues(
  question: SurveyQuestion,
  knownIds: ReadonlySet<string>,
  seenIds: Set<string>,
  issues: LintIssue[]
): void {
  if (seenIds.has(question.id)) {
    issues.push({
      code: "DUPLICATE_QUESTION_ID",
      severity: "error",
      questionId: question.id,
      message: `Duplicate question ID "${question.id}"`,
    });
  } else {
    seenIds.add(question.id);
  }

  if (question.label.trim().length === 0) {
    issues.push({
      code: "MISSING_LABEL",
      severity: "error",
      questionId: question.id,
      message: `Question "${question.id}" is missing a non-empty label`,
    });
  }

  const isChoice = question.type === "single_choice" || question.type === "multi_choice";
  const hasOptions = Array.isArray(question.options) && question.options.length > 0;
  if (isChoice && !hasOptions) {
    issues.push({
      code: "MISSING_CHOICE_OPTIONS",
      severity: "error",
      questionId: question.id,
      message: `Choice question "${question.id}" requires at least one option`,
    });
  }

  if (question.min !== undefined && question.max !== undefined && question.min > question.max) {
    issues.push({
      code: "INVALID_NUMERIC_RANGE",
      severity: "error",
      questionId: question.id,
      message: `Question "${question.id}" has min (${question.min}) greater than max (${question.max})`,
    });
  }

  collectBranchLintIssues(question, knownIds, issues);
}

export function lintSurveySpec(spec: SurveySpec, previousSpec?: SurveySpec): LintReport {
  const issues: LintIssue[] = [];
  if (spec.title.trim().length === 0) {
    issues.push({
      code: "MISSING_LABEL",
      severity: "error",
      message: "Survey title must be non-empty",
    });
  }

  const knownIds = new Set(spec.questions.map((q) => q.id));
  const seenIds = new Set<string>();
  for (const question of spec.questions) {
    collectQuestionLintIssues(question, knownIds, seenIds, issues);
  }

  if (previousSpec) {
    const diff = diffSurveySpecs(previousSpec, spec);
    for (const breaking of diff.breakingChanges) {
      issues.push({
        code: "BREAKING_SCHEMA_EDIT",
        severity: "error",
        questionId: breaking.questionId,
        message: breaking.message,
      });
    }
  }

  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const warningCount = issues.filter((issue) => issue.severity === "warning").length;
  return {
    valid: errorCount === 0,
    errorCount,
    warningCount,
    issues,
  };
}

function diffQuestionOptionsAndBranches(
  baseQuestion: SurveyQuestion,
  targetQuestion: SurveyQuestion,
  changes: QuestionFieldChange[],
  breakingChanges: BreakingChangeDetail[]
): void {
  const baseOptions = baseQuestion.options ?? [];
  const targetOptions = targetQuestion.options ?? [];
  if (JSON.stringify(baseOptions) !== JSON.stringify(targetOptions)) {
    const targetOptionSet = new Set(targetOptions);
    const removedOption = baseOptions.find((opt) => !targetOptionSet.has(opt));
    const isBreaking = removedOption !== undefined;
    changes.push({
      field: "options",
      before: baseOptions,
      after: targetOptions,
      breaking: isBreaking,
    });
    if (isBreaking) {
      breakingChanges.push({
        code: "CHOICE_OPTION_REMOVED",
        questionId: baseQuestion.id,
        message: `Question "${baseQuestion.id}" removed choice option "${removedOption}"`,
      });
    }
  }

  const baseBranches = baseQuestion.branches ?? [];
  const targetBranches = targetQuestion.branches ?? [];
  if (JSON.stringify(baseBranches) !== JSON.stringify(targetBranches)) {
    changes.push({
      field: "branches",
      before: baseBranches,
      after: targetBranches,
      breaking: false,
    });
  }
}

function diffSingleQuestion(
  baseQuestion: SurveyQuestion,
  targetQuestion: SurveyQuestion,
  breakingChanges: BreakingChangeDetail[]
): QuestionFieldChange[] {
  const changes: QuestionFieldChange[] = [];

  if (baseQuestion.type !== targetQuestion.type) {
    changes.push({
      field: "type",
      before: baseQuestion.type,
      after: targetQuestion.type,
      breaking: true,
    });
    breakingChanges.push({
      code: "QUESTION_TYPE_CHANGED",
      questionId: baseQuestion.id,
      message: `Question "${baseQuestion.id}" changed type from "${baseQuestion.type}" to "${targetQuestion.type}"`,
    });
  }

  if (baseQuestion.label !== targetQuestion.label) {
    changes.push({
      field: "label",
      before: baseQuestion.label,
      after: targetQuestion.label,
      breaking: false,
    });
  }

  if (baseQuestion.required !== targetQuestion.required) {
    const tightened = !baseQuestion.required && targetQuestion.required;
    changes.push({
      field: "required",
      before: baseQuestion.required,
      after: targetQuestion.required,
      breaking: tightened,
    });
    if (tightened) {
      breakingChanges.push({
        code: "REQUIRED_TIGHTENED",
        questionId: baseQuestion.id,
        message: `Question "${baseQuestion.id}" changed from optional to required`,
      });
    }
  }

  diffQuestionOptionsAndBranches(baseQuestion, targetQuestion, changes, breakingChanges);
  return changes;
}

export function diffSurveySpecs(baseSpec: SurveySpec, targetSpec: SurveySpec): SurveyDiffResult {
  const baseExport = serializeCanonicalSurvey(baseSpec);
  const targetExport = serializeCanonicalSurvey(targetSpec);
  const breakingChanges: BreakingChangeDetail[] = [];

  if (baseSpec.surveyId !== targetSpec.surveyId) {
    breakingChanges.push({
      code: "SURVEY_ID_CHANGED",
      message: `Survey ID changed from "${baseSpec.surveyId}" to "${targetSpec.surveyId}"`,
    });
  }

  const baseMap = new Map(baseSpec.questions.map((q) => [q.id, q]));
  const targetMap = new Map(targetSpec.questions.map((q) => [q.id, q]));

  const addedQuestions = targetSpec.questions
    .filter((q) => !baseMap.has(q.id))
    .toSorted((a, b) => a.id.localeCompare(b.id));

  const removedQuestions = baseSpec.questions
    .filter((q) => !targetMap.has(q.id))
    .toSorted((a, b) => a.id.localeCompare(b.id));

  for (const removed of removedQuestions) {
    breakingChanges.push({
      code: "QUESTION_REMOVED",
      questionId: removed.id,
      message: `Question "${removed.id}" was removed`,
    });
  }

  const modifiedQuestions: ModifiedQuestionDiff[] = [];
  const sharedIds = baseSpec.questions
    .map((q) => q.id)
    .filter((id) => targetMap.has(id))
    .toSorted((a, b) => a.localeCompare(b));

  for (const id of sharedIds) {
    const baseQ = baseMap.get(id);
    const targetQ = targetMap.get(id);
    if (!baseQ || !targetQ) {
      continue;
    }
    const changes = diffSingleQuestion(baseQ, targetQ, breakingChanges);
    if (changes.length > 0) {
      modifiedQuestions.push({ questionId: id, changes });
    }
  }

  return {
    changed: baseExport.schemaHash !== targetExport.schemaHash,
    hasBreakingChanges: breakingChanges.length > 0,
    baseHash: baseExport.schemaHash,
    targetHash: targetExport.schemaHash,
    addedQuestions,
    removedQuestions,
    modifiedQuestions,
    breakingChanges,
  };
}

function validateDeployRequest(request: DeployApplyRequest): SurveySpec {
  const validation = validateSurveySpec(request.spec);
  if (!validation.valid || !validation.spec) {
    throw new SurveyGitOpsError("VALIDATION_FAILED", "Survey spec validation failed", 400, validation.errors);
  }
  if (!isNonEmptyString(request.commitSha) || !isNonEmptyString(request.actor)) {
    throw new SurveyGitOpsError("BAD_REQUEST", "commitSha and actor must be non-empty strings", 400);
  }
  if (!Number.isInteger(request.prNumber) || request.prNumber <= 0) {
    throw new SurveyGitOpsError("BAD_REQUEST", "prNumber must be a positive integer", 400);
  }
  return validation.spec;
}

export class SurveyAsCodeGitOpsService {
  private readonly surveyOwners = new Map<string, string>();
  private readonly activeSurveys = new Map<string, DeployedSurveyState>();
  private readonly auditTrail = new Map<string, GitAuditEntry[]>();
  private deploymentCounter = 0;

  private assertSurveyAccess(tenantId: string, surveyId: string): void {
    const owner = this.surveyOwners.get(surveyId);
    if (owner !== undefined && owner !== tenantId) {
      throw new SurveyGitOpsError("FORBIDDEN", `Survey "${surveyId}" belongs to another tenant`, 403);
    }
  }

  private stateKey(tenantId: string, surveyId: string): string {
    return `${tenantId}::${surveyId}`;
  }

  private evaluateDeploymentChecks(
    spec: SurveySpec,
    existing: DeployedSurveyState | undefined,
    allowBreaking: boolean
  ): { diff: SurveyDiffResult | null; lint: LintReport } {
    const structuralLint = lintSurveySpec(spec);
    if (!structuralLint.valid) {
      throw new SurveyGitOpsError("LINT_FAILED", "Survey CI lint checks failed", 422, structuralLint);
    }

    const diff = existing ? diffSurveySpecs(existing.spec, spec) : null;
    const fullLint = existing ? lintSurveySpec(spec, existing.spec) : structuralLint;
    if (diff && diff.hasBreakingChanges && !allowBreaking) {
      throw new SurveyGitOpsError(
        "BREAKING_CHANGE_BLOCKED",
        "Breaking schema edits detected; set allowBreaking to proceed",
        409,
        { diff, lint: fullLint }
      );
    }
    return { diff, lint: fullLint };
  }

  public applyDeployment(tenantId: string, request: DeployApplyRequest): DeployApplyResult {
    const spec = validateDeployRequest(request);
    this.assertSurveyAccess(tenantId, spec.surveyId);

    const key = this.stateKey(tenantId, spec.surveyId);
    const existing = this.activeSurveys.get(key);
    const { diff, lint } = this.evaluateDeploymentChecks(spec, existing, Boolean(request.allowBreaking));

    const exported = serializeCanonicalSurvey(spec);
    const nextVersion = existing ? existing.version + 1 : 1;
    this.deploymentCounter += 1;
    const deploymentId = `dep-${nextVersion}-${this.deploymentCounter}-${exported.schemaHash.slice(6, 14)}`;

    const audit: GitAuditEntry = {
      deploymentId,
      tenantId,
      surveyId: spec.surveyId,
      version: nextVersion,
      commitSha: request.commitSha,
      prNumber: request.prNumber,
      actor: request.actor,
      branch: request.branch ?? "main",
      schemaHash: exported.schemaHash,
      previousSchemaHash: existing ? existing.schemaHash : null,
      breakingChangesCount: diff ? diff.breakingChanges.length : 0,
      appliedAt: new Date().toISOString(),
    };

    const state: DeployedSurveyState = {
      tenantId,
      surveyId: spec.surveyId,
      version: nextVersion,
      schemaHash: exported.schemaHash,
      canonicalJson: exported.canonicalJson,
      spec: deserializeCanonicalSurvey(exported.canonicalJson),
      lastAudit: audit,
    };

    this.surveyOwners.set(spec.surveyId, tenantId);
    this.activeSurveys.set(key, state);
    const history = this.auditTrail.get(key) ?? [];
    this.auditTrail.set(key, [...history, audit]);

    return { state, diff, lint, audit };
  }

  public getSurveyState(tenantId: string, surveyId: string): DeployedSurveyState {
    this.assertSurveyAccess(tenantId, surveyId);
    const state = this.activeSurveys.get(this.stateKey(tenantId, surveyId));
    if (!state) {
      throw new SurveyGitOpsError("NOT_FOUND", `Survey "${surveyId}" not found`, 404);
    }
    return state;
  }

  public exportSurvey(
    tenantId: string,
    surveyId: string
  ): CanonicalSurveyExport & {
    version: number;
    surveyId: string;
  } {
    const state = this.getSurveyState(tenantId, surveyId);
    const exported = serializeCanonicalSurvey(state.spec);
    return {
      surveyId: state.surveyId,
      version: state.version,
      canonicalJson: exported.canonicalJson,
      schemaHash: exported.schemaHash,
    };
  }

  public listAuditTrail(tenantId: string, surveyId?: string): GitAuditEntry[] {
    if (surveyId) {
      this.assertSurveyAccess(tenantId, surveyId);
      return [...(this.auditTrail.get(this.stateKey(tenantId, surveyId)) ?? [])];
    }
    const entries: GitAuditEntry[] = [];
    for (const history of this.auditTrail.values()) {
      for (const item of history) {
        if (item.tenantId === tenantId) {
          entries.push(item);
        }
      }
    }
    return entries.toSorted((a, b) => a.deploymentId.localeCompare(b.deploymentId));
  }

  public listSurveys(tenantId: string): DeployedSurveyState[] {
    const results: DeployedSurveyState[] = [];
    for (const state of this.activeSurveys.values()) {
      if (state.tenantId === tenantId) {
        results.push(state);
      }
    }
    return results.toSorted((a, b) => a.surveyId.localeCompare(b.surveyId));
  }
}
