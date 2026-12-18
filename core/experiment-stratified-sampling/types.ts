export type FallbackMode = "none" | "uniform_random";

export type AssignmentSource = "r16_service" | "uniform_random_fallback";

export type SampleDecisionReason =
  | "sampled"
  | "already_sampled"
  | "arm_quota_reached"
  | "skew_guard_held"
  | "below_sampling_rate";

export interface R16Assignment {
  readonly experimentId: string;
  readonly subjectId: string;
  readonly arm: string;
  readonly variantHash: string;
  readonly exposureEventId?: string;
  readonly assignedAt?: string;
}

export interface R16AssignmentProvider {
  isAvailable(): boolean;
  getAssignment(tenantId: string, experimentId: string, subjectId: string): R16Assignment | null;
}

export interface CreateStratifiedExperimentInput {
  readonly tenantId: string;
  readonly experimentId: string;
  readonly name: string;
  readonly arms?: readonly string[];
  readonly perArmQuota: number;
  readonly maxSkewPct?: number;
  readonly samplingRate?: number;
}

export interface StratifiedExperimentConfig {
  readonly tenantId: string;
  readonly experimentId: string;
  readonly name: string;
  readonly arms: readonly string[];
  readonly perArmQuota: number;
  readonly maxSkewPct: number;
  readonly samplingRate: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ArmQuotaStatus {
  readonly arm: string;
  readonly sampledCount: number;
  readonly quota: number;
  readonly fillRatePct: number;
  readonly remaining: number;
  readonly quotaReached: boolean;
}

export interface ExposureCorrelationRecord {
  readonly correlationId: string;
  readonly tenantId: string;
  readonly experimentId: string;
  readonly subjectId: string;
  readonly arm: string;
  readonly r07ExposureEventId: string;
  readonly r16VariantHash: string;
  readonly sampled: boolean;
  readonly fallbackMode: FallbackMode;
  readonly recordedAt: string;
}

export interface SampleEvaluationInput {
  readonly tenantId: string;
  readonly experimentId: string;
  readonly subjectId: string;
  readonly r16VariantHash?: string;
  readonly r16Arm?: string;
  readonly r16ServiceOffline?: boolean;
  readonly r07ExposureEventId?: string;
}

export interface SampleEvaluationResult {
  readonly tenantId: string;
  readonly experimentId: string;
  readonly subjectId: string;
  readonly arm: string;
  readonly sampled: boolean;
  readonly reason: SampleDecisionReason;
  readonly assignmentSource: AssignmentSource;
  readonly fallbackMode: FallbackMode;
  readonly variantHash: string;
  readonly r07ExposureEventId: string | null;
  readonly armQuotaStatus: ArmQuotaStatus;
  readonly skewPct: number;
  readonly withinSkewBudget: boolean;
  readonly evaluatedAt: string;
}

export interface CorrelateExposureInput {
  readonly tenantId: string;
  readonly experimentId: string;
  readonly subjectId: string;
  readonly r07ExposureEventId: string;
  readonly r16VariantHash?: string;
  readonly arm?: string;
}

export interface ExperimentSamplingTelemetry {
  readonly tenantId: string;
  readonly experimentId: string;
  readonly name: string;
  readonly perArmQuota: number;
  readonly maxSkewPct: number;
  readonly totalSampled: number;
  readonly totalEvaluated: number;
  readonly fallbackEvaluations: number;
  readonly skewPct: number;
  readonly withinSkewBudget: boolean;
  readonly arms: readonly ArmQuotaStatus[];
  readonly correlatedExposureCount: number;
  readonly correlations: readonly ExposureCorrelationRecord[];
}

export class StratifiedSamplingError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  public constructor(message: string, code: string, statusCode: number) {
    super(message);
    this.name = "StratifiedSamplingError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ValidationError extends StratifiedSamplingError {
  public constructor(message: string) {
    super(message, "VALIDATION_ERROR", 400);
    this.name = "ValidationError";
  }
}

export class CrossTenantAccessError extends StratifiedSamplingError {
  public constructor(experimentId: string) {
    super(`Cross-tenant access denied for experiment "${experimentId}"`, "CROSS_TENANT_ACCESS", 403);
    this.name = "CrossTenantAccessError";
  }
}

export class ExperimentNotFoundError extends StratifiedSamplingError {
  public constructor(experimentId: string) {
    super(`Experiment "${experimentId}" was not found`, "EXPERIMENT_NOT_FOUND", 404);
    this.name = "ExperimentNotFoundError";
  }
}
