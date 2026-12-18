export type QuestionInputType = "single_select" | "multi_select" | "text" | "boolean" | "scale";

export type PrerequisiteOperator = "equals" | "not_equals" | "includes" | "exists";

export type TraitValue = string | number | boolean | readonly string[];

export interface PrerequisiteCondition {
  readonly traitKey: string;
  readonly operator: PrerequisiteOperator;
  readonly expectedValue?: string | number | boolean;
}

export interface ProfileQuestion {
  readonly questionId: string;
  readonly traitKey: string;
  readonly prompt: string;
  readonly inputType: QuestionInputType;
  readonly options?: readonly string[];
  readonly priority: number;
  readonly consentPurpose: string;
  readonly prerequisite?: PrerequisiteCondition;
  readonly crmFieldMapping?: string;
}

export interface ProfilePlan {
  readonly planId: string;
  readonly tenantId: string;
  readonly name: string;
  readonly maxQuestionsPerSession: number;
  readonly questions: readonly ProfileQuestion[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly planHash: string;
}

export interface ConfigureProfilePlanInput {
  readonly tenantId: string;
  readonly planId?: string;
  readonly name: string;
  readonly maxQuestionsPerSession?: number;
  readonly questions: readonly ProfileQuestion[];
  readonly now?: string;
}

export interface CapturedTrait {
  readonly questionId: string;
  readonly traitKey: string;
  readonly value: TraitValue;
  readonly consentGranted: boolean;
  readonly consentPurpose: string;
  readonly capturedAt: string;
  readonly sessionId: string;
}

export interface SkippedQuestionRecord {
  readonly questionId: string;
  readonly traitKey: string;
  readonly optOut: boolean;
  readonly skippedAt: string;
  readonly sessionId: string;
}

export interface SessionDripRecord {
  readonly sessionId: string;
  readonly servedQuestionIds: readonly string[];
  readonly lastServedAt: string;
}

export interface CrmTraitSyncEntry {
  readonly traitKey: string;
  readonly crmField: string;
  readonly value: TraitValue;
  readonly consentGranted: boolean;
  readonly consentPurpose: string;
  readonly capturedAt: string;
}

export interface R26CrmTraitSyncPayload {
  readonly syncId: string;
  readonly schemaVersion: "r26.zero_party_trait_sync.v1";
  readonly tenantId: string;
  readonly userId: string;
  readonly planId: string;
  readonly generatedAt: string;
  readonly eligibleForSyncCount: number;
  readonly suppressedCount: number;
  readonly traits: readonly CrmTraitSyncEntry[];
}

export type NextQuestionReason =
  | "served"
  | "session_cap_reached"
  | "profile_complete"
  | "prerequisites_unmet";

export interface GetNextQuestionInput {
  readonly tenantId: string;
  readonly planId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly now?: string;
}

export interface NextQuestionResult {
  readonly planId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly question: ProfileQuestion | null;
  readonly reason: NextQuestionReason;
  readonly sessionServedCount: number;
  readonly maxQuestionsPerSession: number;
  readonly profileCompletionPercent: number;
  readonly remainingQuestionsCount: number;
}

export interface SubmitTraitAnswerInput {
  readonly tenantId: string;
  readonly planId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly questionId: string;
  readonly value?: TraitValue;
  readonly consentGranted?: boolean;
  readonly consentPurpose?: string;
  readonly skipped?: boolean;
  readonly optOut?: boolean;
  readonly capturedAt?: string;
}

export type SubmissionStatus = "answered" | "skipped_opt_out" | "skipped_temporary";

export interface SubmitTraitAnswerResult {
  readonly planId: string;
  readonly userId: string;
  readonly questionId: string;
  readonly traitKey: string;
  readonly status: SubmissionStatus;
  readonly capturedTrait: CapturedTrait | null;
  readonly profileCompletionPercent: number;
  readonly crmSyncPayload: R26CrmTraitSyncPayload;
}

export interface GetUserProfileInput {
  readonly tenantId: string;
  readonly planId: string;
  readonly userId: string;
  readonly now?: string;
}

export interface UserProgressiveProfile {
  readonly tenantId: string;
  readonly planId: string;
  readonly userId: string;
  readonly traits: Readonly<Record<string, CapturedTrait>>;
  readonly answeredQuestionIds: readonly string[];
  readonly optedOutQuestionIds: readonly string[];
  readonly sessionHistory: Readonly<Record<string, SessionDripRecord>>;
  readonly totalQuestions: number;
  readonly resolvedQuestions: number;
  readonly profileCompletionPercent: number;
  readonly crmSyncPayload: R26CrmTraitSyncPayload;
  readonly updatedAt: string;
}

export type ProgressiveProfilingErrorCode =
  | "UNAUTHORIZED_TENANT"
  | "FORBIDDEN_CROSS_TENANT"
  | "PLAN_NOT_FOUND"
  | "QUESTION_NOT_FOUND"
  | "INVALID_INPUT"
  | "DUPLICATE_SUBMISSION";
