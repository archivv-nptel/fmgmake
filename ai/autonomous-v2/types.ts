export const FEATURE_ID = "R22-F35" as const;
export const CONTRACT_TIER = "Core-Unique" as const;
export const CONTRACT_VERSION = "internal.core.v1" as const;
export const STORAGE_MODEL = "fmgmake_autonomous_agent_runs_f35" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.self_optimizing_autonomous_domain_agent_v2.v1" as const;

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export type AgentRunStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "rolled_back"
  | "degraded_advisory"
  | "cancelled";

export type RewardDecision = "promote" | "hold" | "rollback_recommended";

export type GuardrailViolationCode =
  | "DLP_PII_DETECTED"
  | "MUTATION_BUDGET_EXCEEDED"
  | "HITL_APPROVAL_REQUIRED";

export interface GuardrailViolation {
  readonly code: GuardrailViolationCode;
  readonly message: string;
  readonly severity: "block" | "approval_required";
}

export interface GuardrailCheckResult {
  readonly passed: boolean;
  readonly requiresHumanApproval: boolean;
  readonly dlpBlocked: boolean;
  readonly budgetExceeded: boolean;
  readonly violations: readonly GuardrailViolation[];
}

export interface RewardSignals {
  readonly completionRateDelta: number;
  readonly dropoffReduction: number;
  readonly sentimentLift: number;
  readonly sampleSize: number;
}

export interface RewardEvaluation {
  readonly compositeScore: number;
  readonly decision: RewardDecision;
  readonly signals: RewardSignals;
  readonly evaluatedAt: string;
  readonly traceHash: string;
}

export interface PolicyVersionRecord {
  readonly version: string;
  readonly promptTemplate: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
  readonly isLastKnownGood: boolean;
}

export interface AdvisoryDiagnostic {
  readonly mode: "degraded_advisory";
  readonly frozenMutations: true;
  readonly activePolicyVersion: string;
  readonly lastKnownGoodVersion: string;
  readonly recommendations: readonly string[];
  readonly generatedAt: string;
}

export interface CloudEventEnvelope<TData extends Record<string, unknown>> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: TData;
}

export interface AutonomousAgentRunRecord {
  readonly runId: string;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly surveyId: string;
  readonly actorId: string;
  readonly status: AgentRunStatus;
  readonly policyVersion: string;
  readonly previousPolicyVersion: string;
  readonly lastKnownGoodVersion: string;
  readonly proposedPrompt: string;
  readonly impactScore: number;
  readonly mutationsUsed: number;
  readonly maxMutationBudget: number;
  readonly hitlApprovalThreshold: number;
  readonly humanApproved: boolean;
  readonly guardrails: GuardrailCheckResult;
  readonly reward: RewardEvaluation | null;
  readonly advisory: AdvisoryDiagnostic | null;
  readonly traceHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly cancelledAt: string | null;
}

export interface TenantRuntimeState {
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly degradedReason: string | null;
  readonly activePolicyVersion: string;
  readonly lastKnownGoodVersion: string;
  readonly policyHistory: readonly PolicyVersionRecord[];
}

export interface RewardMetricsSummary {
  readonly totalRuns: number;
  readonly activeRuns: number;
  readonly promotedRuns: number;
  readonly rolledBackRuns: number;
  readonly averageCompositeReward: number;
  readonly averageCompletionRateDelta: number;
  readonly averageDropoffReduction: number;
  readonly averageSentimentLift: number;
}

export interface ListRunsFilters {
  readonly runId?: string | undefined;
  readonly surveyId?: string | undefined;
}

export interface ListRunsResponse {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly degradedReason: string | null;
  readonly activePolicyVersion: string;
  readonly lastKnownGoodVersion: string;
  readonly rewardMetrics: RewardMetricsSummary;
  readonly runs: readonly AutonomousAgentRunRecord[];
}

export interface StartRunInput {
  readonly surveyId: string;
  readonly proposedPrompt: string;
  readonly impactScore: number;
  readonly mutationsRequested?: number | undefined;
  readonly maxMutationBudget?: number | undefined;
  readonly hitlApprovalThreshold?: number | undefined;
  readonly humanApproved?: boolean | undefined;
  readonly tenantId?: string | undefined;
}

export interface EvaluateRewardInput {
  readonly runId: string;
  readonly completionRateDelta: number;
  readonly dropoffReduction: number;
  readonly sentimentLift: number;
  readonly sampleSize: number;
}

export interface RollbackRunInput {
  readonly runId: string;
  readonly reason: string;
  readonly targetPolicyVersion?: string | undefined;
}

export interface SetDegradedModeInput {
  readonly enabled: boolean;
  readonly reason: string;
}

export interface ServiceActionResult<TResult> {
  readonly result: TResult;
  readonly event: CloudEventEnvelope<Record<string, unknown>>;
}
