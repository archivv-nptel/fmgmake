export const BILLING_ENTITLEMENTS_TABLE = "fmgmake_billing_entitlements_f20" as const;

export const METERING_CLOUDEVENT_TYPE =
  "com.meridian.r22.stripe_usage_metering_self_serve_billing.v1" as const;

export const METERING_OWNERSHIP = "OWN-14" as const;

export const METERING_CONTRACT = "contracts.telemetry.otel.v1" as const;

export const METERING_ADAPTER_MODE = "THIN-ADAPTER" as const;

export const DEFAULT_ENTITLEMENT_CACHE_TTL_MS = 30_000;

export const DEFAULT_SOFT_LIMIT_RATIO = 0.8;

export const USAGE_PRECISION_SCALE = 1_000_000;

export type PlanTier = "free" | "starter" | "pro" | "enterprise";

export type AggregationMode = "sum" | "max" | "last_during_period";

export type ThresholdState = "ok" | "soft_limit_reached" | "hard_limit_exceeded";

export type AlertSeverity = "warning" | "critical";

export type MeteringCloudEventAction =
  | "usage.ingested"
  | "entitlement.upserted"
  | "threshold.soft_limit_reached"
  | "threshold.hard_limit_exceeded"
  | "stripe.rollup_flushed";

export interface MeterUsageEventInput {
  readonly organizationId: string;
  readonly idempotencyKey: string;
  readonly metricKey: string;
  readonly quantity: number;
  readonly timestampIso?: string;
  readonly stripeCustomerId?: string;
  readonly stripeMeterEventName?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface RecordedMeterUsageEvent {
  readonly id: string;
  readonly organizationId: string;
  readonly idempotencyKey: string;
  readonly metricKey: string;
  readonly quantity: number;
  readonly quantityMicros: number;
  readonly periodKey: string;
  readonly timestampIso: string;
  readonly recordedAtIso: string;
  readonly stripeCustomerId?: string;
  readonly stripeMeterEventName?: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface UsageRollupRecord {
  readonly organizationId: string;
  readonly periodKey: string;
  readonly metricKey: string;
  readonly aggregationMode: AggregationMode;
  readonly totalQuantity: number;
  readonly totalMicros: number;
  readonly eventCount: number;
  readonly lastEventTimestampIso: string;
  readonly updatedAtIso: string;
}

export interface EntitlementRecord {
  readonly table: typeof BILLING_ENTITLEMENTS_TABLE;
  readonly id: string;
  readonly organizationId: string;
  readonly planTier: PlanTier;
  readonly metricKey: string;
  readonly stripeCustomerId?: string;
  readonly stripeSubscriptionId?: string;
  readonly hardLimit: number;
  readonly softLimitRatio: number;
  readonly aggregationMode: AggregationMode;
  readonly allowOverage: boolean;
  readonly updatedAtIso: string;
}

export interface UpsertEntitlementInput {
  readonly organizationId: string;
  readonly planTier: PlanTier;
  readonly metricKey: string;
  readonly stripeCustomerId?: string;
  readonly stripeSubscriptionId?: string;
  readonly hardLimit: number;
  readonly softLimitRatio?: number;
  readonly aggregationMode?: AggregationMode;
  readonly allowOverage?: boolean;
}

export interface ThresholdAlert {
  readonly id: string;
  readonly organizationId: string;
  readonly metricKey: string;
  readonly periodKey: string;
  readonly severity: AlertSeverity;
  readonly state: Exclude<ThresholdState, "ok">;
  readonly usedQuantity: number;
  readonly hardLimit: number;
  readonly utilizationRatio: number;
  readonly triggeredAtIso: string;
}

export interface EvaluateEntitlementInput {
  readonly organizationId: string;
  readonly metricKey: string;
  readonly periodKey?: string;
  readonly requestedQuantity?: number;
}

export interface EntitlementEvaluationResult {
  readonly organizationId: string;
  readonly metricKey: string;
  readonly periodKey: string;
  readonly planTier: PlanTier;
  readonly allowed: boolean;
  readonly allowOverage: boolean;
  readonly thresholdState: ThresholdState;
  readonly usedQuantity: number;
  readonly requestedQuantity: number;
  readonly projectedQuantity: number;
  readonly hardLimit: number;
  readonly softLimit: number;
  readonly remainingQuantity: number;
  readonly utilizationRatio: number;
  readonly cacheHit: boolean;
  readonly evaluationDurationMs: number;
  readonly evaluatedAtIso: string;
}

export interface IngestUsageResult {
  readonly deduplicated: boolean;
  readonly event: RecordedMeterUsageEvent;
  readonly rollup: UsageRollupRecord;
  readonly alert?: ThresholdAlert;
  readonly evaluation?: EntitlementEvaluationResult;
}

export interface StripeMeterRollupPayload {
  readonly organizationId: string;
  readonly stripeCustomerId?: string;
  readonly metricKey: string;
  readonly periodKey: string;
  readonly value: number;
  readonly eventCount: number;
  readonly idempotencyKey: string;
  readonly flushedAtIso: string;
}

export interface MeteringCloudEventData {
  readonly ownership: typeof METERING_OWNERSHIP;
  readonly contract: typeof METERING_CONTRACT;
  readonly adapterMode: typeof METERING_ADAPTER_MODE;
  readonly table: typeof BILLING_ENTITLEMENTS_TABLE;
  readonly action: MeteringCloudEventAction;
  readonly organizationId: string;
  readonly metricKey?: string;
  readonly periodKey?: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface MeteringCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof METERING_CLOUDEVENT_TYPE;
  readonly source: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: MeteringCloudEventData;
}

export type CloudEventSink = (event: MeteringCloudEvent) => void;

export type Clock = () => Date;
