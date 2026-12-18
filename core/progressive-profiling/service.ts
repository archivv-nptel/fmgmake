import type {
  CapturedTrait,
  ConfigureProfilePlanInput,
  CrmTraitSyncEntry,
  GetNextQuestionInput,
  GetUserProfileInput,
  NextQuestionResult,
  PrerequisiteCondition,
  ProfilePlan,
  ProfileQuestion,
  ProgressiveProfilingErrorCode,
  R26CrmTraitSyncPayload,
  SessionDripRecord,
  SkippedQuestionRecord,
  SubmitTraitAnswerInput,
  SubmitTraitAnswerResult,
  TraitValue,
  UserProgressiveProfile,
} from "./types";

const R26_SCHEMA_VERSION = "r26.zero_party_trait_sync.v1" as const;

export class ProgressiveProfilingError extends Error {
  readonly code: ProgressiveProfilingErrorCode;

  constructor(code: ProgressiveProfilingErrorCode, message: string) {
    super(message);
    this.name = "ProgressiveProfilingError";
    this.code = code;
  }
}

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

interface MutableUserState {
  readonly tenantId: string;
  readonly planId: string;
  readonly userId: string;
  readonly traitsByKey: Map<string, CapturedTrait>;
  readonly answeredQuestionIds: Set<string>;
  readonly optedOutQuestionIds: Set<string>;
  readonly resolvedTraitKeys: Set<string>;
  readonly skippedRecords: SkippedQuestionRecord[];
  readonly sessionHistory: Map<string, SessionDripRecord>;
  updatedAt: string;
}

function assertNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ProgressiveProfilingError("INVALID_INPUT", `${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function assertTenantId(tenantId: string): string {
  const trimmed = tenantId.trim();
  if (!trimmed) {
    throw new ProgressiveProfilingError("UNAUTHORIZED_TENANT", "A valid tenantId is required");
  }
  return trimmed;
}

function sortQuestionsByPriority(questions: readonly ProfileQuestion[]): readonly ProfileQuestion[] {
  return questions.toSorted((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.questionId.localeCompare(b.questionId);
  });
}

function evaluatePrerequisite(
  condition: PrerequisiteCondition | undefined,
  traitsByKey: ReadonlyMap<string, CapturedTrait>
): boolean {
  if (!condition) {
    return true;
  }
  const captured = traitsByKey.get(condition.traitKey);
  if (!captured) {
    return false;
  }

  switch (condition.operator) {
    case "exists": {
      return true;
    }
    case "equals": {
      return captured.value === condition.expectedValue;
    }
    case "not_equals": {
      return captured.value !== condition.expectedValue;
    }
    case "includes": {
      if (condition.expectedValue === undefined) {
        return false;
      }
      const target = String(condition.expectedValue);
      if (Array.isArray(captured.value)) {
        return captured.value.includes(target);
      }
      if (typeof captured.value === "string") {
        return captured.value.includes(target);
      }
      return false;
    }
    default: {
      throw new ProgressiveProfilingError(
        "INVALID_INPUT",
        `Unsupported prerequisite operator: ${String(condition.operator)}`
      );
    }
  }
}

function validateTraitValue(question: ProfileQuestion, value: TraitValue | undefined): TraitValue {
  if (value === undefined) {
    throw new ProgressiveProfilingError(
      "INVALID_INPUT",
      `Answer value is required for question ${question.questionId}`
    );
  }

  switch (question.inputType) {
    case "boolean": {
      if (typeof value !== "boolean") {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Question ${question.questionId} requires a boolean value`
        );
      }
      return value;
    }
    case "scale": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Question ${question.questionId} requires a finite numeric value`
        );
      }
      return value;
    }
    case "multi_select": {
      if (!Array.isArray(value) || value.length === 0) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Question ${question.questionId} requires a non-empty string array`
        );
      }
      if (question.options && question.options.length > 0) {
        for (const item of value) {
          if (!question.options.includes(item)) {
            throw new ProgressiveProfilingError(
              "INVALID_INPUT",
              `Invalid option "${item}" for question ${question.questionId}`
            );
          }
        }
      }
      return value;
    }
    case "single_select": {
      if (typeof value !== "string" || !value.trim()) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Question ${question.questionId} requires a non-empty string option`
        );
      }
      if (question.options && question.options.length > 0 && !question.options.includes(value)) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Invalid option "${value}" for question ${question.questionId}`
        );
      }
      return value;
    }
    case "text": {
      if (typeof value !== "string" || !value.trim()) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Question ${question.questionId} requires non-empty text`
        );
      }
      return value.trim();
    }
    default: {
      throw new ProgressiveProfilingError(
        "INVALID_INPUT",
        `Unsupported question inputType: ${String(question.inputType)}`
      );
    }
  }
}

export class ProgressiveProfilingStore {
  private readonly plans = new Map<string, ProfilePlan>();
  private readonly userStates = new Map<string, MutableUserState>();

  private buildUserKey(tenantId: string, planId: string, userId: string): string {
    return `${tenantId}::${planId}::${userId}`;
  }

  private getAuthorizedPlan(tenantId: string, planId: string): ProfilePlan {
    const validTenantId = assertTenantId(tenantId);
    const validPlanId = assertNonEmpty(planId, "planId");
    const plan = this.plans.get(validPlanId);
    if (!plan) {
      throw new ProgressiveProfilingError("PLAN_NOT_FOUND", `Profile plan "${validPlanId}" was not found`);
    }
    if (plan.tenantId !== validTenantId) {
      throw new ProgressiveProfilingError(
        "FORBIDDEN_CROSS_TENANT",
        `Tenant "${validTenantId}" is not authorized to access plan "${validPlanId}"`
      );
    }
    return plan;
  }

  private getOrCreateUserState(
    tenantId: string,
    planId: string,
    userId: string,
    now: string
  ): MutableUserState {
    const key = this.buildUserKey(tenantId, planId, userId);
    const existing = this.userStates.get(key);
    if (existing) {
      return existing;
    }
    const created: MutableUserState = {
      tenantId,
      planId,
      userId,
      traitsByKey: new Map<string, CapturedTrait>(),
      answeredQuestionIds: new Set<string>(),
      optedOutQuestionIds: new Set<string>(),
      resolvedTraitKeys: new Set<string>(),
      skippedRecords: [],
      sessionHistory: new Map<string, SessionDripRecord>(),
      updatedAt: now,
    };
    this.userStates.set(key, created);
    return created;
  }

  private isQuestionResolved(question: ProfileQuestion, state: MutableUserState): boolean {
    return (
      state.answeredQuestionIds.has(question.questionId) ||
      state.optedOutQuestionIds.has(question.questionId) ||
      state.resolvedTraitKeys.has(question.traitKey)
    );
  }

  private computeCompletion(
    plan: ProfilePlan,
    state: MutableUserState
  ): {
    readonly resolvedCount: number;
    readonly remainingCount: number;
    readonly percent: number;
  } {
    const total = plan.questions.length;
    if (total === 0) {
      return { resolvedCount: 0, remainingCount: 0, percent: 100 };
    }
    let resolvedCount = 0;
    for (const question of plan.questions) {
      if (this.isQuestionResolved(question, state)) {
        resolvedCount += 1;
      }
    }
    const remainingCount = total - resolvedCount;
    const percent = Math.round((resolvedCount / total) * 100);
    return { resolvedCount, remainingCount, percent };
  }

  private buildCrmSyncPayload(
    plan: ProfilePlan,
    state: MutableUserState,
    generatedAt: string
  ): R26CrmTraitSyncPayload {
    const questionByTraitKey = new Map<string, ProfileQuestion>();
    for (const question of plan.questions) {
      questionByTraitKey.set(question.traitKey, question);
    }

    const allTraits = Array.from(state.traitsByKey.values()).toSorted((a, b) =>
      a.traitKey.localeCompare(b.traitKey)
    );

    const syncEntries: CrmTraitSyncEntry[] = [];
    let suppressedCount = 0;

    for (const trait of allTraits) {
      if (!trait.consentGranted) {
        suppressedCount += 1;
        continue;
      }
      const matchedQuestion = questionByTraitKey.get(trait.traitKey);
      const crmField = matchedQuestion?.crmFieldMapping ?? `zpd.${trait.traitKey}`;
      syncEntries.push({
        traitKey: trait.traitKey,
        crmField,
        value: trait.value,
        consentGranted: trait.consentGranted,
        consentPurpose: trait.consentPurpose,
        capturedAt: trait.capturedAt,
      });
    }

    const digestInput = JSON.stringify({
      tenantId: state.tenantId,
      planId: state.planId,
      userId: state.userId,
      traits: syncEntries,
    });

    return {
      syncId: `r26_sync_${fnv1aHex(digestInput)}`,
      schemaVersion: R26_SCHEMA_VERSION,
      tenantId: state.tenantId,
      userId: state.userId,
      planId: state.planId,
      generatedAt,
      eligibleForSyncCount: syncEntries.length,
      suppressedCount,
      traits: syncEntries,
    };
  }

  configureProfilePlan(input: ConfigureProfilePlanInput): ProfilePlan {
    const tenantId = assertTenantId(input.tenantId);
    const name = assertNonEmpty(input.name, "name");
    const now = input.now ?? new Date().toISOString();
    const maxQuestionsPerSession = input.maxQuestionsPerSession ?? 1;

    if (!Number.isInteger(maxQuestionsPerSession) || maxQuestionsPerSession < 1) {
      throw new ProgressiveProfilingError(
        "INVALID_INPUT",
        "maxQuestionsPerSession must be a positive integer"
      );
    }

    if (input.questions.length === 0) {
      throw new ProgressiveProfilingError("INVALID_INPUT", "At least one profile question is required");
    }

    const seenQuestionIds = new Set<string>();
    const seenTraitKeys = new Set<string>();
    const normalizedQuestions: ProfileQuestion[] = [];

    for (const q of input.questions) {
      const questionId = assertNonEmpty(q.questionId, "questionId");
      const traitKey = assertNonEmpty(q.traitKey, "traitKey");
      const prompt = assertNonEmpty(q.prompt, "prompt");
      const consentPurpose = assertNonEmpty(q.consentPurpose, "consentPurpose");

      if (seenQuestionIds.has(questionId)) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Duplicate questionId "${questionId}" in profile plan`
        );
      }
      if (seenTraitKeys.has(traitKey)) {
        throw new ProgressiveProfilingError(
          "INVALID_INPUT",
          `Duplicate traitKey "${traitKey}" in profile plan`
        );
      }
      seenQuestionIds.add(questionId);
      seenTraitKeys.add(traitKey);

      normalizedQuestions.push({
        ...q,
        questionId,
        traitKey,
        prompt,
        consentPurpose,
      });
    }

    const sortedQuestions = sortQuestionsByPriority(normalizedQuestions);
    const planHash = fnv1aHex(
      JSON.stringify({
        tenantId,
        name,
        maxQuestionsPerSession,
        questions: sortedQuestions,
      })
    );

    const planId = input.planId
      ? assertNonEmpty(input.planId, "planId")
      : `plan_${fnv1aHex(`${tenantId}:${name}:${planHash}`)}`;

    const existing = this.plans.get(planId);
    if (existing && existing.tenantId !== tenantId) {
      throw new ProgressiveProfilingError(
        "FORBIDDEN_CROSS_TENANT",
        `Tenant "${tenantId}" cannot overwrite plan "${planId}" owned by another tenant`
      );
    }

    const plan: ProfilePlan = {
      planId,
      tenantId,
      name,
      maxQuestionsPerSession,
      questions: sortedQuestions,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      planHash,
    };

    this.plans.set(planId, plan);
    return plan;
  }

  listPlans(tenantId: string): readonly ProfilePlan[] {
    const validTenantId = assertTenantId(tenantId);
    const matching: ProfilePlan[] = [];
    for (const plan of this.plans.values()) {
      if (plan.tenantId === validTenantId) {
        matching.push(plan);
      }
    }
    return matching.toSorted((a, b) => a.planId.localeCompare(b.planId));
  }

  getNextQuestionForSession(input: GetNextQuestionInput): NextQuestionResult {
    const plan = this.getAuthorizedPlan(input.tenantId, input.planId);
    const userId = assertNonEmpty(input.userId, "userId");
    const sessionId = assertNonEmpty(input.sessionId, "sessionId");
    const now = input.now ?? new Date().toISOString();

    const state = this.getOrCreateUserState(plan.tenantId, plan.planId, userId, now);
    const completion = this.computeCompletion(plan, state);

    if (completion.remainingCount === 0) {
      return {
        planId: plan.planId,
        userId,
        sessionId,
        question: null,
        reason: "profile_complete",
        sessionServedCount: state.sessionHistory.get(sessionId)?.servedQuestionIds.length ?? 0,
        maxQuestionsPerSession: plan.maxQuestionsPerSession,
        profileCompletionPercent: completion.percent,
        remainingQuestionsCount: 0,
      };
    }

    const existingSession = state.sessionHistory.get(sessionId);
    const servedInSession = existingSession?.servedQuestionIds ?? [];

    if (servedInSession.length >= plan.maxQuestionsPerSession) {
      return {
        planId: plan.planId,
        userId,
        sessionId,
        question: null,
        reason: "session_cap_reached",
        sessionServedCount: servedInSession.length,
        maxQuestionsPerSession: plan.maxQuestionsPerSession,
        profileCompletionPercent: completion.percent,
        remainingQuestionsCount: completion.remainingCount,
      };
    }

    let nextQuestion: ProfileQuestion | null = null;
    for (const question of plan.questions) {
      if (this.isQuestionResolved(question, state)) {
        continue;
      }
      if (servedInSession.includes(question.questionId)) {
        continue;
      }
      if (!evaluatePrerequisite(question.prerequisite, state.traitsByKey)) {
        continue;
      }
      nextQuestion = question;
      break;
    }

    if (!nextQuestion) {
      return {
        planId: plan.planId,
        userId,
        sessionId,
        question: null,
        reason: "prerequisites_unmet",
        sessionServedCount: servedInSession.length,
        maxQuestionsPerSession: plan.maxQuestionsPerSession,
        profileCompletionPercent: completion.percent,
        remainingQuestionsCount: completion.remainingCount,
      };
    }

    const updatedServed = [...servedInSession, nextQuestion.questionId];
    state.sessionHistory.set(sessionId, {
      sessionId,
      servedQuestionIds: updatedServed,
      lastServedAt: now,
    });
    state.updatedAt = now;

    return {
      planId: plan.planId,
      userId,
      sessionId,
      question: nextQuestion,
      reason: "served",
      sessionServedCount: updatedServed.length,
      maxQuestionsPerSession: plan.maxQuestionsPerSession,
      profileCompletionPercent: completion.percent,
      remainingQuestionsCount: completion.remainingCount,
    };
  }

  submitTraitAnswer(input: SubmitTraitAnswerInput): SubmitTraitAnswerResult {
    const plan = this.getAuthorizedPlan(input.tenantId, input.planId);
    const userId = assertNonEmpty(input.userId, "userId");
    const sessionId = assertNonEmpty(input.sessionId, "sessionId");
    const questionId = assertNonEmpty(input.questionId, "questionId");
    const capturedAt = input.capturedAt ?? new Date().toISOString();

    const question = plan.questions.find((q) => q.questionId === questionId);
    if (!question) {
      throw new ProgressiveProfilingError(
        "QUESTION_NOT_FOUND",
        `Question "${questionId}" does not exist in plan "${plan.planId}"`
      );
    }

    const state = this.getOrCreateUserState(plan.tenantId, plan.planId, userId, capturedAt);

    if (this.isQuestionResolved(question, state)) {
      throw new ProgressiveProfilingError(
        "DUPLICATE_SUBMISSION",
        `Question "${questionId}" has already been resolved for user "${userId}"`
      );
    }

    const existingSession = state.sessionHistory.get(sessionId);
    const servedIds = existingSession?.servedQuestionIds ?? [];
    if (!servedIds.includes(questionId)) {
      state.sessionHistory.set(sessionId, {
        sessionId,
        servedQuestionIds: [...servedIds, questionId],
        lastServedAt: capturedAt,
      });
    }

    if (input.skipped) {
      const optOut = Boolean(input.optOut);
      state.skippedRecords.push({
        questionId,
        traitKey: question.traitKey,
        optOut,
        skippedAt: capturedAt,
        sessionId,
      });
      if (optOut) {
        state.optedOutQuestionIds.add(questionId);
        state.resolvedTraitKeys.add(question.traitKey);
      }
      state.updatedAt = capturedAt;
      const completion = this.computeCompletion(plan, state);
      const crmSyncPayload = this.buildCrmSyncPayload(plan, state, capturedAt);

      return {
        planId: plan.planId,
        userId,
        questionId,
        traitKey: question.traitKey,
        status: optOut ? "skipped_opt_out" : "skipped_temporary",
        capturedTrait: null,
        profileCompletionPercent: completion.percent,
        crmSyncPayload,
      };
    }

    const validatedValue = validateTraitValue(question, input.value);
    const consentGranted = Boolean(input.consentGranted);
    const consentPurpose = input.consentPurpose?.trim() || question.consentPurpose;

    const capturedTrait: CapturedTrait = {
      questionId,
      traitKey: question.traitKey,
      value: validatedValue,
      consentGranted,
      consentPurpose,
      capturedAt,
      sessionId,
    };

    state.traitsByKey.set(question.traitKey, capturedTrait);
    state.answeredQuestionIds.add(questionId);
    state.resolvedTraitKeys.add(question.traitKey);
    state.updatedAt = capturedAt;

    const completion = this.computeCompletion(plan, state);
    const crmSyncPayload = this.buildCrmSyncPayload(plan, state, capturedAt);

    return {
      planId: plan.planId,
      userId,
      questionId,
      traitKey: question.traitKey,
      status: "answered",
      capturedTrait,
      profileCompletionPercent: completion.percent,
      crmSyncPayload,
    };
  }

  getUserProfile(input: GetUserProfileInput): UserProgressiveProfile {
    const plan = this.getAuthorizedPlan(input.tenantId, input.planId);
    const userId = assertNonEmpty(input.userId, "userId");
    const now = input.now ?? new Date().toISOString();

    const state = this.getOrCreateUserState(plan.tenantId, plan.planId, userId, now);
    const completion = this.computeCompletion(plan, state);
    const crmSyncPayload = this.buildCrmSyncPayload(plan, state, now);

    const traitsRecord: Record<string, CapturedTrait> = {};
    for (const [key, value] of state.traitsByKey.entries()) {
      traitsRecord[key] = value;
    }

    const sessionRecord: Record<string, SessionDripRecord> = {};
    for (const [sessionId, record] of state.sessionHistory.entries()) {
      sessionRecord[sessionId] = record;
    }

    return {
      tenantId: plan.tenantId,
      planId: plan.planId,
      userId,
      traits: traitsRecord,
      answeredQuestionIds: Array.from(state.answeredQuestionIds).toSorted(),
      optedOutQuestionIds: Array.from(state.optedOutQuestionIds).toSorted(),
      sessionHistory: sessionRecord,
      totalQuestions: plan.questions.length,
      resolvedQuestions: completion.resolvedCount,
      profileCompletionPercent: completion.percent,
      crmSyncPayload,
      updatedAt: state.updatedAt,
    };
  }
}

export function createProgressiveProfilingStore(): ProgressiveProfilingStore {
  return new ProgressiveProfilingStore();
}
