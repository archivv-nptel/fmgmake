export const FEATURE_ID = "R22-F08" as const;
export const CONTRACT_TIER = "OWN-19" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.webhook_r03_trigger_automation.v1" as const;
export const ISOLATE_COLD_START_SLA_MS = 20 as const;

export type WebhookStatus = "active" | "paused" | "disabled";

export type DeliveryStatus = "delivered" | "retrying" | "dlq_buffered" | "failed";

export type JsonPrimitive = string | number | boolean | null;
export type TriggerPayload = Readonly<Record<string, JsonPrimitive>>;

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface WebhookSubscription {
  readonly webhookId: string;
  readonly tenantId: string;
  readonly createdBy: string;
  readonly targetUrl: string;
  readonly eventTypes: readonly string[];
  readonly signingSecret: string;
  readonly maxRetries: number;
  readonly status: WebhookStatus;
  readonly createdAt: string;
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly time: string;
  readonly tenantId: string;
  readonly data: TriggerPayload;
}

export interface WebhookDeliveryRecord {
  readonly deliveryId: string;
  readonly webhookId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly signature: string;
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly nextRetryDelayMs: number;
  readonly coldStartMs: number;
  readonly slaBreached: boolean;
  readonly degradedBuffered: boolean;
  readonly event: CloudEventEnvelope;
  readonly createdAt: string;
  readonly lastError?: string;
}

export interface DlqEntry {
  readonly dlqId: string;
  readonly deliveryId: string;
  readonly webhookId: string;
  readonly tenantId: string;
  readonly reason: string;
  readonly replayable: boolean;
  readonly enqueuedAt: string;
}

export interface DlqStats {
  readonly totalBuffered: number;
  readonly replayableCount: number;
  readonly degradedMode: boolean;
}

export interface RegisterWebhookInput {
  readonly targetUrl: string;
  readonly eventTypes: readonly string[];
  readonly signingSecret: string;
  readonly maxRetries?: number;
}

export interface DispatchTriggerInput {
  readonly webhookId: string;
  readonly idempotencyKey: string;
  readonly payload: TriggerPayload;
  readonly simulateFailure?: boolean;
  readonly coldStartMs?: number;
}

export interface DispatchTriggerOutput {
  readonly delivery: WebhookDeliveryRecord;
  readonly deduplicated: boolean;
}

export interface WebhookStateSnapshot {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly cloudEventType: typeof CLOUD_EVENT_TYPE;
  readonly degradedMode: boolean;
  readonly subscriptions: readonly WebhookSubscription[];
  readonly deliveries: readonly WebhookDeliveryRecord[];
  readonly dlq: readonly DlqEntry[];
  readonly dlqStats: DlqStats;
}

export type ServiceSuccess<T> = {
  readonly ok: true;
  readonly status: number;
  readonly data: T;
};

export type ServiceFailure = {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly message: string;
};

export type ServiceResult<T> = ServiceSuccess<T> | ServiceFailure;
