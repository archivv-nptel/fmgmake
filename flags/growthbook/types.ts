export const MODULE_OWNERSHIP = "OWN-14";
export const TELEMETRY_CONTRACT = "contracts.telemetry.otel.v1";
export const ADAPTER_TIER = "THIN-ADAPTER";
export const MODULE_OWNER = "R16";
export const EXPERIMENT_ASSIGNMENTS_TABLE = "fmgmake_experiment_assignments_f25";
export const CLOUDEVENT_TYPE = "com.meridian.r22.r16_feature_flags_controlled_rollout_sdk.v1";
export const CLOUDEVENT_SOURCE = "/flags/growthbook/r22-f25";
export const LOCAL_EVAL_SLA_MS = 2;

export type FlagValue = boolean | string | number | Record<string, unknown> | null;

export type AttributeValue = string | number | boolean | readonly string[];

export type EvaluationAttributes = Record<string, AttributeValue>;

export type TenantRole = "flag_admin" | "flag_editor" | "flag_reader" | "sdk_evaluator";

export interface TenantContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly role: TenantRole;
}

export type ConditionOperator =
  | "eq"
  | "neq"
  | "in"
  | "not_in"
  | "contains"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "exists";

export interface TargetingCondition {
  readonly attribute: string;
  readonly operator: ConditionOperator;
  readonly value?: AttributeValue;
}

export interface ExperimentVariation {
  readonly key: string;
  readonly value: FlagValue;
  readonly weight: number;
}

export interface TargetingRule {
  readonly id: string;
  readonly description?: string;
  readonly conditions: readonly TargetingCondition[];
  readonly rolloutPercentage: number;
  readonly value?: FlagValue;
  readonly experimentKey?: string;
  readonly variations?: readonly ExperimentVariation[];
}

export interface ForcedOverride {
  readonly subjectKey: string;
  readonly value: FlagValue;
  readonly variationKey?: string;
  readonly reason?: string;
  readonly updatedAt: string;
}

export interface FeatureFlagDefinition {
  readonly flagKey: string;
  readonly tenantId: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly killSwitch: boolean;
  readonly killSwitchValue?: FlagValue;
  readonly defaultValue: FlagValue;
  readonly onValue: FlagValue;
  readonly rolloutPercentage: number;
  readonly hashSeed: number;
  readonly hashSalt: string;
  readonly rules: readonly TargetingRule[];
  readonly overrides: Record<string, ForcedOverride>;
  readonly experimentKey?: string;
  readonly variations?: readonly ExperimentVariation[];
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertFlagInput {
  readonly flagKey: string;
  readonly tenantId?: string;
  readonly description?: string;
  readonly enabled?: boolean;
  readonly killSwitch?: boolean;
  readonly killSwitchValue?: FlagValue;
  readonly defaultValue: FlagValue;
  readonly onValue?: FlagValue;
  readonly rolloutPercentage?: number;
  readonly hashSeed?: number;
  readonly hashSalt?: string;
  readonly rules?: readonly TargetingRule[];
  readonly experimentKey?: string;
  readonly variations?: readonly ExperimentVariation[];
}

export type EvaluationReason =
  | "kill_switch"
  | "forced_override"
  | "targeting_rule"
  | "percentage_rollout"
  | "experiment_bucket"
  | "flag_disabled"
  | "flag_not_found"
  | "store_degraded_fallback";

export interface EvaluateFlagInput {
  readonly flagKey: string;
  readonly subjectKey: string;
  readonly attributes?: EvaluationAttributes;
  readonly defaultValue?: FlagValue;
  readonly recordAssignment?: boolean;
}

export interface FlagEvaluationResult {
  readonly flagKey: string;
  readonly tenantId: string;
  readonly subjectKey: string;
  readonly value: FlagValue;
  readonly variationKey: string;
  readonly reason: EvaluationReason;
  readonly bucket: number;
  readonly hashValue: number;
  readonly ruleId?: string;
  readonly experimentKey?: string;
  readonly degraded: boolean;
  readonly evaluationMs: number;
  readonly slaMet: boolean;
  readonly evaluatedAt: string;
}

export interface ExperimentAssignmentRecord {
  readonly id: string;
  readonly tableName: typeof EXPERIMENT_ASSIGNMENTS_TABLE;
  readonly tenantId: string;
  readonly flagKey: string;
  readonly experimentKey: string;
  readonly subjectKey: string;
  readonly variationKey: string;
  readonly assignedValue: FlagValue;
  readonly bucket: number;
  readonly hashValue: number;
  readonly ruleId?: string;
  readonly assignedAt: string;
}

export interface AssignmentFilter {
  readonly flagKey?: string;
  readonly experimentKey?: string;
  readonly subjectKey?: string;
}

export interface CloudEventPayload {
  readonly action: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly flagKey: string;
  readonly ownership: typeof MODULE_OWNERSHIP;
  readonly contract: typeof TELEMETRY_CONTRACT;
  readonly adapterTier: typeof ADAPTER_TIER;
  readonly owner: typeof MODULE_OWNER;
  readonly details: Record<string, unknown>;
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof CLOUDEVENT_SOURCE;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: CloudEventPayload;
}

export interface SlaSnapshot {
  readonly thresholdMs: number;
  readonly totalEvaluations: number;
  readonly breachCount: number;
  readonly complianceRate: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export class TenantIsolationError extends Error {
  readonly code = "TENANT_ISOLATION_VIOLATION";
  readonly statusCode = 403;

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export class FlagValidationError extends Error {
  readonly code = "FLAG_VALIDATION_ERROR";
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "FlagValidationError";
  }
}

export class FlagNotFoundError extends Error {
  readonly code = "FLAG_NOT_FOUND";
  readonly statusCode = 404;

  constructor(flagKey: string) {
    super(`Feature flag "${flagKey}" was not found for tenant.`);
    this.name = "FlagNotFoundError";
  }
}

export class FlagStoreDegradedError extends Error {
  readonly code = "FLAG_STORE_DEGRADED";
  readonly statusCode = 503;

  constructor(message = "Feature flag store is currently degraded.") {
    super(message);
    this.name = "FlagStoreDegradedError";
  }
}
