export type SurveyQuestionType = "text" | "single_choice" | "multi_choice" | "rating" | "boolean" | "number";

export interface SurveyBranchRule {
  whenEquals: string | number | boolean;
  targetQuestionId: string;
}

export interface SurveyQuestion {
  id: string;
  type: SurveyQuestionType;
  label: string;
  required: boolean;
  options?: string[];
  min?: number;
  max?: number;
  branches?: SurveyBranchRule[];
}

export interface SurveySpec {
  schemaVersion: string;
  surveyId: string;
  title: string;
  description?: string;
  locale?: string;
  questions: SurveyQuestion[];
  metadata?: Record<string, string>;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  spec?: SurveySpec;
}

export type LintSeverity = "error" | "warning";

export type LintRuleCode =
  | "DUPLICATE_QUESTION_ID"
  | "MISSING_LABEL"
  | "INVALID_BRANCH_TARGET"
  | "MISSING_CHOICE_OPTIONS"
  | "INVALID_NUMERIC_RANGE"
  | "BREAKING_SCHEMA_EDIT";

export interface LintIssue {
  code: LintRuleCode;
  severity: LintSeverity;
  message: string;
  questionId?: string;
}

export interface LintReport {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: LintIssue[];
}

export type BreakingChangeCode =
  | "SURVEY_ID_CHANGED"
  | "QUESTION_REMOVED"
  | "QUESTION_TYPE_CHANGED"
  | "CHOICE_OPTION_REMOVED"
  | "REQUIRED_TIGHTENED";

export interface BreakingChangeDetail {
  code: BreakingChangeCode;
  message: string;
  questionId?: string;
}

export interface QuestionFieldChange {
  field: string;
  before: unknown;
  after: unknown;
  breaking: boolean;
}

export interface ModifiedQuestionDiff {
  questionId: string;
  changes: QuestionFieldChange[];
}

export interface SurveyDiffResult {
  changed: boolean;
  hasBreakingChanges: boolean;
  baseHash: string;
  targetHash: string;
  addedQuestions: SurveyQuestion[];
  removedQuestions: SurveyQuestion[];
  modifiedQuestions: ModifiedQuestionDiff[];
  breakingChanges: BreakingChangeDetail[];
}

export interface CanonicalSurveyExport {
  canonicalJson: string;
  schemaHash: string;
}

export interface DeployApplyRequest {
  spec: SurveySpec;
  commitSha: string;
  prNumber: number;
  actor: string;
  branch?: string;
  allowBreaking?: boolean;
}

export interface GitAuditEntry {
  deploymentId: string;
  tenantId: string;
  surveyId: string;
  version: number;
  commitSha: string;
  prNumber: number;
  actor: string;
  branch: string;
  schemaHash: string;
  previousSchemaHash: string | null;
  breakingChangesCount: number;
  appliedAt: string;
}

export interface DeployedSurveyState {
  tenantId: string;
  surveyId: string;
  version: number;
  schemaHash: string;
  canonicalJson: string;
  spec: SurveySpec;
  lastAudit: GitAuditEntry;
}

export interface DeployApplyResult {
  state: DeployedSurveyState;
  diff: SurveyDiffResult | null;
  lint: LintReport;
  audit: GitAuditEntry;
}

export type SurveyGitOpsErrorCode =
  | "VALIDATION_FAILED"
  | "LINT_FAILED"
  | "BREAKING_CHANGE_BLOCKED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "BAD_REQUEST";

export class SurveyGitOpsError extends Error {
  public readonly code: SurveyGitOpsErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  public constructor(code: SurveyGitOpsErrorCode, message: string, statusCode: number, details?: unknown) {
    super(message);
    this.name = "SurveyGitOpsError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
