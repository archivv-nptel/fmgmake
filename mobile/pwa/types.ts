export const R22_F34_FEATURE_ID = "R22-F34" as const;
export const R22_F34_CONTRACT_TIER = "Core-Unique" as const;
export const R22_F34_CONTRACT_VERSION = "internal.core.v1" as const;
export const R22_F34_STORAGE_MODEL = "fmgmake_mobile_sync_cursors_f34" as const;
export const R22_F34_CLOUDEVENT_TYPE =
  "com.meridian.r22.offline_first_responsive_pwa_push_alerts.v1" as const;

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export type DeltaOperation = "upsert" | "delete";

export interface SyncDeltaItem {
  readonly mutationId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly operation: DeltaOperation;
  readonly clientTimestampMs: number;
  readonly payload: Record<string, unknown>;
}

export interface SyncDeltaBatchInput {
  readonly deviceId: string;
  readonly clientCursor: number;
  readonly batchId?: string;
  readonly deltas: readonly SyncDeltaItem[];
}

export type ConflictResolutionStatus = "applied" | "duplicate_ignored" | "conflict_resolved_server_wins";

export interface SyncedEntityRecord {
  readonly entityKey: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly deleted: boolean;
  readonly updatedAtMs: number;
  readonly updatedByDeviceId: string;
  readonly lastMutationId: string;
  readonly tieBreakerHash: string;
  readonly payload: Record<string, unknown>;
  readonly version: number;
}

export interface DeltaMutationOutcome {
  readonly mutationId: string;
  readonly entityKey: string;
  readonly status: ConflictResolutionStatus;
  readonly serverVersion: number;
  readonly winningRecord: SyncedEntityRecord;
}

export interface SyncCursorRecord {
  readonly storageModel: typeof R22_F34_STORAGE_MODEL;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly actorId: string;
  readonly serverCursor: number;
  readonly lastClientCursor: number;
  readonly vectorChecksum: string;
  readonly appliedCount: number;
  readonly conflictCount: number;
  readonly duplicateCount: number;
  readonly lastBatchId: string;
  readonly lastSyncedAt: string;
}

export interface PwaCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof R22_F34_CLOUDEVENT_TYPE;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: Record<string, unknown>;
}

export interface SyncDeltaResult {
  readonly acknowledged: boolean;
  readonly degradedModeActive: boolean;
  readonly cursor: SyncCursorRecord;
  readonly outcomes: readonly DeltaMutationOutcome[];
  readonly serverChanges: readonly SyncedEntityRecord[];
  readonly cloudEvent: PwaCloudEvent;
}

export type PwaPlatform = "ios_pwa" | "android_pwa" | "desktop_pwa" | "web";

export interface QuietHoursConfig {
  readonly enabled: boolean;
  readonly startHourUtc: number;
  readonly endHourUtc: number;
}

export interface PushSubscriptionKeys {
  readonly p256dh: string;
  readonly auth: string;
}

export interface RegisterPushInput {
  readonly deviceId: string;
  readonly endpoint: string;
  readonly keys: PushSubscriptionKeys;
  readonly platform?: PwaPlatform;
  readonly userAgent?: string;
  readonly quietHours?: QuietHoursConfig;
  readonly r08EncryptedEnvelopeEnabled?: boolean;
}

export interface PushSubscriptionRecord {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly actorId: string;
  readonly endpoint: string;
  readonly keys: PushSubscriptionKeys;
  readonly platform: PwaPlatform;
  readonly userAgent: string;
  readonly quietHours: QuietHoursConfig;
  readonly r08EncryptedEnvelopeEnabled: boolean;
  readonly active: boolean;
  readonly registeredAt: string;
  readonly updatedAt: string;
}

export type AlertPriority = "critical" | "high" | "normal" | "low";

export type AlertDeliveryStatus = "dispatched" | "deferred_quiet_hours" | "queued_retry_buffer";

export interface DispatchAlertInput {
  readonly alertId?: string;
  readonly title: string;
  readonly body: string;
  readonly priority: AlertPriority;
  readonly targetDeviceIds?: readonly string[];
  readonly r08EncryptedEnvelope?: boolean;
  readonly r08KeyId?: string;
  readonly evaluatedAtIso?: string;
}

export interface QueuedPushAlert {
  readonly alertId: string;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly priority: AlertPriority;
  readonly deliveryStatus: AlertDeliveryStatus;
  readonly degradedModeActive: boolean;
  readonly quietHoursSuppressed: boolean;
  readonly r08EncryptedEnvelope: boolean;
  readonly r08KeyId: string | null;
  readonly payloadDigest: string;
  readonly titlePreview: string;
  readonly attemptCount: number;
  readonly queuedAt: string;
}

export interface DispatchAlertResult {
  readonly alertId: string;
  readonly degradedModeActive: boolean;
  readonly totalTargets: number;
  readonly dispatchedCount: number;
  readonly deferredQuietHoursCount: number;
  readonly retryBufferedCount: number;
  readonly deliveries: readonly QueuedPushAlert[];
  readonly cloudEvent: PwaCloudEvent;
}

export interface DegradedModeState {
  readonly tenantId: string;
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

export interface SetDegradedModeInput {
  readonly enabled: boolean;
  readonly reason?: string;
}

export interface SetDegradedModeResult {
  readonly state: DegradedModeState;
  readonly flushedRetryCount: number;
  readonly remainingRetryBufferSize: number;
  readonly cloudEvent: PwaCloudEvent;
}

export interface RevokePushResult {
  readonly revoked: boolean;
  readonly deviceId: string;
  readonly tenantId: string;
  readonly cloudEvent: PwaCloudEvent;
}

export interface PwaQueueTelemetry {
  readonly totalSubscriptions: number;
  readonly totalCursors: number;
  readonly totalDispatchedAlerts: number;
  readonly totalDeferredQuietHours: number;
  readonly retryBufferSize: number;
  readonly degradedMode: DegradedModeState;
  readonly latestVectorChecksum: string;
}

export interface PwaStateSnapshot {
  readonly featureId: typeof R22_F34_FEATURE_ID;
  readonly contractTier: typeof R22_F34_CONTRACT_TIER;
  readonly contractVersion: typeof R22_F34_CONTRACT_VERSION;
  readonly storageModel: typeof R22_F34_STORAGE_MODEL;
  readonly cloudEventType: typeof R22_F34_CLOUDEVENT_TYPE;
  readonly tenantId: string;
  readonly cursors: readonly SyncCursorRecord[];
  readonly subscriptions: readonly PushSubscriptionRecord[];
  readonly telemetry: PwaQueueTelemetry;
  readonly retryBuffer: readonly QueuedPushAlert[];
  readonly recentAlerts: readonly QueuedPushAlert[];
  readonly recentEvents: readonly PwaCloudEvent[];
}
