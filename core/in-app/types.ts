export const FEATURE_ID = "R22-F02" as const;
export const CONTRACT_TIER = "OWN-19" as const;
export const CONTRACT_SCHEMAS = "contracts.auth.rebac.grpc.v1 + contracts.e2ee.openmls.v1" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.in_app_behavioral_micro_surveys.v1" as const;
export const SLA_P95_BUDGET_MS = 650 as const;

export const STATIC_FALLBACK_PROMPT = "How satisfied are you with your experience today? (1-5)" as const;

export type BehavioralTriggerType = "page_view" | "rage_click" | "feature_adoption" | "checkout_drop";

export type SurveyStatus = "active" | "archived";

export interface RebacActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface BehavioralRule {
  readonly triggerType: BehavioralTriggerType;
  readonly routePattern: string;
  readonly minOccurrences: number;
  readonly cooldownMs: number;
  readonly samplingRate: number;
}

export interface MicroSurveyRecord {
  readonly surveyId: string;
  readonly tenantId: string;
  readonly title: string;
  readonly prompt: string;
  readonly rule: BehavioralRule;
  readonly status: SurveyStatus;
  readonly digest: string;
  readonly createdBy: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface CreateMicroSurveyInput {
  readonly tenantId?: string | undefined;
  readonly title: string;
  readonly prompt: string;
  readonly rule: BehavioralRule;
  readonly idempotencyKey?: string | undefined;
  readonly nowMs?: number | undefined;
}

export interface BehavioralEventItem {
  readonly eventId: string;
  readonly userId: string;
  readonly triggerType: BehavioralTriggerType;
  readonly route: string;
  readonly occurrences: number;
  readonly timestampMs: number;
}

export interface EvaluateTriggerBatchInput {
  readonly tenantId?: string | undefined;
  readonly events: readonly BehavioralEventItem[];
  readonly idempotencyKey?: string | undefined;
  readonly nowMs?: number | undefined;
}

export type TriggerDecisionReason =
  | "matched"
  | "degraded_static_fallback"
  | "no_matching_rule"
  | "cooldown_active"
  | "sampled_out";

export interface TriggerEvaluationDecision {
  readonly eventId: string;
  readonly userId: string;
  readonly triggered: boolean;
  readonly surveyId: string | null;
  readonly prompt: string | null;
  readonly reason: TriggerDecisionReason;
  readonly adaptiveTargetingApplied: boolean;
  readonly eventDigest: string;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export interface EvaluateTriggerBatchResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly processedCount: number;
  readonly triggeredCount: number;
  readonly turnaroundMs: number;
  readonly batchDigest: string;
  readonly idempotentReplay: boolean;
  readonly decisions: readonly TriggerEvaluationDecision[];
  readonly cloudEvent: CloudEventEnvelope<{
    readonly tenantId: string;
    readonly batchDigest: string;
    readonly processedCount: number;
    readonly triggeredCount: number;
    readonly degradedMode: boolean;
  }>;
}

export interface CreateSurveyResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly survey: MicroSurveyRecord;
  readonly idempotentReplay: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly surveyId: string;
    readonly tenantId: string;
    readonly digest: string;
  }>;
}

export interface DegradedModeInput {
  readonly tenantId?: string | undefined;
  readonly enabled: boolean;
  readonly reason?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly nowMs?: number | undefined;
}

export interface DegradedModeState {
  readonly tenantId: string;
  readonly enabled: boolean;
  readonly reason: string;
  readonly fallbackPrompt: string;
  readonly updatedBy: string;
  readonly updatedAtMs: number;
}

export interface DegradedModeResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly state: DegradedModeState;
  readonly idempotentReplay: boolean;
}

export interface SlaTelemetrySnapshot {
  readonly sampleCount: number;
  readonly p50TurnaroundMs: number;
  readonly p95TurnaroundMs: number;
  readonly maxTurnaroundMs: number;
  readonly slaBudgetMs: typeof SLA_P95_BUDGET_MS;
  readonly withinSla: boolean;
}

export interface ListMicroSurveysResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractSchemas: typeof CONTRACT_SCHEMAS;
  readonly tenantId: string;
  readonly degradedMode: DegradedModeState;
  readonly surveys: readonly MicroSurveyRecord[];
  readonly sla: SlaTelemetrySnapshot;
}

export interface ArchiveSurveyResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly survey: MicroSurveyRecord;
}

export type ServiceErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_ERROR";

export class MicroSurveyServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly statusCode: number;

  constructor(code: ServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "MicroSurveyServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
