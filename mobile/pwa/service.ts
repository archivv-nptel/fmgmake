import {
  R22_F34_CLOUDEVENT_TYPE,
  R22_F34_CONTRACT_TIER,
  R22_F34_CONTRACT_VERSION,
  R22_F34_FEATURE_ID,
  R22_F34_STORAGE_MODEL,
} from "./types";
import type {
  ActorContext,
  DegradedModeState,
  DeltaMutationOutcome,
  DispatchAlertInput,
  DispatchAlertResult,
  PushSubscriptionRecord,
  PwaCloudEvent,
  PwaStateSnapshot,
  QueuedPushAlert,
  QuietHoursConfig,
  RegisterPushInput,
  RevokePushResult,
  SetDegradedModeInput,
  SetDegradedModeResult,
  SyncCursorRecord,
  SyncDeltaBatchInput,
  SyncDeltaResult,
  SyncedEntityRecord,
} from "./types";

const FNV1A_32_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;

const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  enabled: false,
  startHourUtc: 22,
  endHourUtc: 6,
};

export class PwaServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "PwaServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function fnv1a32Hex(input: string): string {
  let hash = FNV1A_32_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_32_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function canonicalStringify(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b));
    const serialized = entries.map(([key, val]) => `${JSON.stringify(key)}:${canonicalStringify(val)}`);
    return `{${serialized.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function computeVectorChecksum(records: readonly SyncedEntityRecord[]): string {
  const ordered = records.toSorted((a, b) => a.entityKey.localeCompare(b.entityKey));
  if (ordered.length === 0) {
    return fnv1a32Hex("empty:vector");
  }
  const canonical = ordered
    .map(
      (record) =>
        `${record.entityKey}|v${String(record.version)}|d${record.deleted ? "1" : "0"}|t${String(record.updatedAtMs)}|m${record.lastMutationId}|p${canonicalStringify(record.payload)}`
    )
    .join(";");
  return fnv1a32Hex(canonical);
}

export function isWithinQuietHours(quietHours: QuietHoursConfig, evaluatedAtIso: string): boolean {
  if (!quietHours.enabled) {
    return false;
  }
  const timestamp = new Date(evaluatedAtIso);
  if (Number.isNaN(timestamp.getTime())) {
    return false;
  }
  const hour = timestamp.getUTCHours();
  const { startHourUtc, endHourUtc } = quietHours;
  if (startHourUtc === endHourUtc) {
    return true;
  }
  if (startHourUtc < endHourUtc) {
    return hour >= startHourUtc && hour < endHourUtc;
  }
  return hour >= startHourUtc || hour < endHourUtc;
}

interface TenantStore {
  monotonicCursor: number;
  eventSequence: number;
  entities: Map<string, SyncedEntityRecord>;
  processedMutations: Map<string, DeltaMutationOutcome>;
  cursors: Map<string, SyncCursorRecord>;
  subscriptions: Map<string, PushSubscriptionRecord>;
  retryBuffer: QueuedPushAlert[];
  recentAlerts: QueuedPushAlert[];
  recentEvents: PwaCloudEvent[];
  degradedMode: DegradedModeState;
}

export class OfflinePwaSyncService {
  private readonly tenants = new Map<string, TenantStore>();
  private readonly deviceOwnerIndex = new Map<string, string>();

  private getOrCreateTenantStore(tenantId: string): TenantStore {
    const existing = this.tenants.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const created: TenantStore = {
      monotonicCursor: 0,
      eventSequence: 0,
      entities: new Map<string, SyncedEntityRecord>(),
      processedMutations: new Map<string, DeltaMutationOutcome>(),
      cursors: new Map<string, SyncCursorRecord>(),
      subscriptions: new Map<string, PushSubscriptionRecord>(),
      retryBuffer: [],
      recentAlerts: [],
      recentEvents: [],
      degradedMode: {
        tenantId,
        enabled: false,
        reason: null,
        updatedBy: null,
        updatedAt: null,
      },
    };
    this.tenants.set(tenantId, created);
    return created;
  }

  private createCloudEvent(
    store: TenantStore,
    tenantId: string,
    subject: string,
    data: Record<string, unknown>,
    nowIso: string
  ): PwaCloudEvent {
    store.eventSequence += 1;
    const eventId = `evt-${R22_F34_FEATURE_ID.toLowerCase()}-${fnv1a32Hex(`${tenantId}:${subject}:${String(store.eventSequence)}:${nowIso}`)}`;
    const event: PwaCloudEvent = {
      specversion: "1.0",
      id: eventId,
      source: `/fmgmake/${R22_F34_STORAGE_MODEL}/${tenantId}`,
      type: R22_F34_CLOUDEVENT_TYPE,
      time: nowIso,
      subject,
      datacontenttype: "application/json",
      data,
    };
    store.recentEvents.push(event);
    if (store.recentEvents.length > 50) {
      store.recentEvents.splice(0, store.recentEvents.length - 50);
    }
    return event;
  }

  private assertDeviceOwnership(tenantId: string, deviceId: string): void {
    const ownerTenant = this.deviceOwnerIndex.get(deviceId);
    if (ownerTenant !== undefined && ownerTenant !== tenantId) {
      throw new PwaServiceError(
        403,
        "TENANT_DEVICE_ISOLATION_VIOLATION",
        `Device '${deviceId}' belongs to a different tenant.`
      );
    }
  }

  syncDeltaBatch(actor: ActorContext, input: SyncDeltaBatchInput): SyncDeltaResult {
    this.assertDeviceOwnership(actor.tenantId, input.deviceId);
    const store = this.getOrCreateTenantStore(actor.tenantId);
    this.deviceOwnerIndex.set(input.deviceId, actor.tenantId);

    const nowIso = new Date().toISOString();
    const outcomes: DeltaMutationOutcome[] = [];
    let appliedCount = 0;
    let conflictCount = 0;
    let duplicateCount = 0;

    for (const delta of input.deltas) {
      const entityKey = `${delta.entityType}:${delta.entityId}`;
      const previousOutcome = store.processedMutations.get(delta.mutationId);
      if (previousOutcome !== undefined) {
        const duplicateOutcome: DeltaMutationOutcome = {
          mutationId: delta.mutationId,
          entityKey,
          status: "duplicate_ignored",
          serverVersion: previousOutcome.serverVersion,
          winningRecord: previousOutcome.winningRecord,
        };
        outcomes.push(duplicateOutcome);
        duplicateCount += 1;
        continue;
      }

      const incomingTieBreaker = fnv1a32Hex(`${delta.mutationId}:${input.deviceId}:${entityKey}`);
      const existingRecord = store.entities.get(entityKey);

      const incomingWins =
        existingRecord === undefined ||
        delta.clientTimestampMs > existingRecord.updatedAtMs ||
        (delta.clientTimestampMs === existingRecord.updatedAtMs &&
          incomingTieBreaker.localeCompare(existingRecord.tieBreakerHash) > 0);

      if (incomingWins) {
        store.monotonicCursor += 1;
        const nextVersion = existingRecord === undefined ? 1 : existingRecord.version + 1;
        const updatedRecord: SyncedEntityRecord = {
          entityKey,
          entityType: delta.entityType,
          entityId: delta.entityId,
          deleted: delta.operation === "delete",
          updatedAtMs: delta.clientTimestampMs,
          updatedByDeviceId: input.deviceId,
          lastMutationId: delta.mutationId,
          tieBreakerHash: incomingTieBreaker,
          payload: delta.operation === "delete" ? {} : { ...delta.payload },
          version: nextVersion,
        };
        store.entities.set(entityKey, updatedRecord);
        const outcome: DeltaMutationOutcome = {
          mutationId: delta.mutationId,
          entityKey,
          status: "applied",
          serverVersion: nextVersion,
          winningRecord: updatedRecord,
        };
        store.processedMutations.set(delta.mutationId, outcome);
        outcomes.push(outcome);
        appliedCount += 1;
      } else {
        const outcome: DeltaMutationOutcome = {
          mutationId: delta.mutationId,
          entityKey,
          status: "conflict_resolved_server_wins",
          serverVersion: existingRecord.version,
          winningRecord: existingRecord,
        };
        store.processedMutations.set(delta.mutationId, outcome);
        outcomes.push(outcome);
        conflictCount += 1;
      }
    }

    const allEntities = Array.from(store.entities.values()).toSorted((a, b) =>
      a.entityKey.localeCompare(b.entityKey)
    );
    const vectorChecksum = computeVectorChecksum(allEntities);
    const previousCursor = store.cursors.get(input.deviceId);
    const effectiveServerCursor = Math.max(
      store.monotonicCursor,
      previousCursor === undefined ? 0 : previousCursor.serverCursor
    );
    const batchId =
      input.batchId ??
      `batch-${fnv1a32Hex(`${actor.tenantId}:${input.deviceId}:${String(effectiveServerCursor)}:${nowIso}`)}`;

    const cursorRecord: SyncCursorRecord = {
      storageModel: R22_F34_STORAGE_MODEL,
      tenantId: actor.tenantId,
      deviceId: input.deviceId,
      actorId: actor.actorId,
      serverCursor: effectiveServerCursor,
      lastClientCursor: Math.max(
        input.clientCursor,
        previousCursor === undefined ? 0 : previousCursor.lastClientCursor
      ),
      vectorChecksum,
      appliedCount: (previousCursor === undefined ? 0 : previousCursor.appliedCount) + appliedCount,
      conflictCount: (previousCursor === undefined ? 0 : previousCursor.conflictCount) + conflictCount,
      duplicateCount: (previousCursor === undefined ? 0 : previousCursor.duplicateCount) + duplicateCount,
      lastBatchId: batchId,
      lastSyncedAt: nowIso,
    };
    store.cursors.set(input.deviceId, cursorRecord);

    const cloudEvent = this.createCloudEvent(
      store,
      actor.tenantId,
      `sync_delta:${input.deviceId}`,
      {
        action: "sync_delta",
        deviceId: input.deviceId,
        batchId,
        serverCursor: cursorRecord.serverCursor,
        vectorChecksum,
        appliedCount,
        conflictCount,
        duplicateCount,
        degradedModeActive: store.degradedMode.enabled,
      },
      nowIso
    );

    return {
      acknowledged: true,
      degradedModeActive: store.degradedMode.enabled,
      cursor: cursorRecord,
      outcomes,
      serverChanges: allEntities,
      cloudEvent,
    };
  }

  registerPushSubscription(
    actor: ActorContext,
    input: RegisterPushInput
  ): { subscription: PushSubscriptionRecord; cloudEvent: PwaCloudEvent } {
    this.assertDeviceOwnership(actor.tenantId, input.deviceId);
    const store = this.getOrCreateTenantStore(actor.tenantId);
    this.deviceOwnerIndex.set(input.deviceId, actor.tenantId);

    const nowIso = new Date().toISOString();
    const existing = store.subscriptions.get(input.deviceId);
    const quietHours: QuietHoursConfig = input.quietHours ?? DEFAULT_QUIET_HOURS;

    const subscription: PushSubscriptionRecord = {
      tenantId: actor.tenantId,
      deviceId: input.deviceId,
      actorId: actor.actorId,
      endpoint: input.endpoint,
      keys: {
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
      },
      platform: input.platform ?? "web",
      userAgent: input.userAgent ?? "unknown",
      quietHours: {
        enabled: quietHours.enabled,
        startHourUtc: quietHours.startHourUtc,
        endHourUtc: quietHours.endHourUtc,
      },
      r08EncryptedEnvelopeEnabled: input.r08EncryptedEnvelopeEnabled ?? true,
      active: true,
      registeredAt: existing === undefined ? nowIso : existing.registeredAt,
      updatedAt: nowIso,
    };

    store.subscriptions.set(input.deviceId, subscription);

    const cloudEvent = this.createCloudEvent(
      store,
      actor.tenantId,
      `register_push:${input.deviceId}`,
      {
        action: "register_push",
        deviceId: input.deviceId,
        platform: subscription.platform,
        quietHoursEnabled: subscription.quietHours.enabled,
        r08EncryptedEnvelopeEnabled: subscription.r08EncryptedEnvelopeEnabled,
      },
      nowIso
    );

    return { subscription, cloudEvent };
  }

  revokePushSubscription(actor: ActorContext, deviceId: string): RevokePushResult {
    this.assertDeviceOwnership(actor.tenantId, deviceId);
    const store = this.getOrCreateTenantStore(actor.tenantId);
    const existing = store.subscriptions.get(deviceId);
    if (existing === undefined) {
      throw new PwaServiceError(
        404,
        "PUSH_SUBSCRIPTION_NOT_FOUND",
        `No active push subscription found for device '${deviceId}'.`
      );
    }

    store.subscriptions.delete(deviceId);
    const nowIso = new Date().toISOString();
    const cloudEvent = this.createCloudEvent(
      store,
      actor.tenantId,
      `revoke_push:${deviceId}`,
      {
        action: "revoke_push",
        deviceId,
      },
      nowIso
    );

    return {
      revoked: true,
      deviceId,
      tenantId: actor.tenantId,
      cloudEvent,
    };
  }

  dispatchPushAlert(actor: ActorContext, input: DispatchAlertInput): DispatchAlertResult {
    const store = this.getOrCreateTenantStore(actor.tenantId);
    const nowIso = input.evaluatedAtIso ?? new Date().toISOString();
    const alertId =
      input.alertId ?? `alert-${fnv1a32Hex(`${actor.tenantId}:${input.title}:${input.priority}:${nowIso}`)}`;

    let targets: PushSubscriptionRecord[];
    if (input.targetDeviceIds !== undefined && input.targetDeviceIds.length > 0) {
      targets = [];
      for (const targetDeviceId of input.targetDeviceIds) {
        this.assertDeviceOwnership(actor.tenantId, targetDeviceId);
        const sub = store.subscriptions.get(targetDeviceId);
        if (sub !== undefined && sub.active) {
          targets.push(sub);
        }
      }
    } else {
      targets = Array.from(store.subscriptions.values())
        .filter((sub) => sub.active)
        .toSorted((a, b) => a.deviceId.localeCompare(b.deviceId));
    }

    const deliveries: QueuedPushAlert[] = [];
    let dispatchedCount = 0;
    let deferredQuietHoursCount = 0;
    let retryBufferedCount = 0;

    for (const sub of targets) {
      const useEncryptedEnvelope = (input.r08EncryptedEnvelope ?? true) || sub.r08EncryptedEnvelopeEnabled;
      const payloadDigest = fnv1a32Hex(
        `${alertId}:${sub.deviceId}:${input.priority}:${input.title}:${input.body}:${useEncryptedEnvelope ? "r08" : "plain"}`
      );
      const quietSuppressed = input.priority !== "critical" && isWithinQuietHours(sub.quietHours, nowIso);

      let deliveryStatus: QueuedPushAlert["deliveryStatus"];
      if (store.degradedMode.enabled) {
        deliveryStatus = "queued_retry_buffer";
        retryBufferedCount += 1;
      } else if (quietSuppressed) {
        deliveryStatus = "deferred_quiet_hours";
        deferredQuietHoursCount += 1;
      } else {
        deliveryStatus = "dispatched";
        dispatchedCount += 1;
      }

      const queuedAlert: QueuedPushAlert = {
        alertId,
        tenantId: actor.tenantId,
        deviceId: sub.deviceId,
        priority: input.priority,
        deliveryStatus,
        degradedModeActive: store.degradedMode.enabled,
        quietHoursSuppressed: quietSuppressed,
        r08EncryptedEnvelope: useEncryptedEnvelope,
        r08KeyId: useEncryptedEnvelope ? (input.r08KeyId ?? "r08-default-tenant-key") : null,
        payloadDigest,
        titlePreview: useEncryptedEnvelope ? "[R08_ENCRYPTED_ENVELOPE]" : input.title,
        attemptCount: deliveryStatus === "dispatched" ? 1 : 0,
        queuedAt: nowIso,
      };

      deliveries.push(queuedAlert);
      store.recentAlerts.push(queuedAlert);
      if (deliveryStatus === "queued_retry_buffer") {
        store.retryBuffer.push(queuedAlert);
      }
    }

    if (store.recentAlerts.length > 100) {
      store.recentAlerts.splice(0, store.recentAlerts.length - 100);
    }

    const cloudEvent = this.createCloudEvent(
      store,
      actor.tenantId,
      `dispatch_alert:${alertId}`,
      {
        action: "dispatch_alert",
        alertId,
        priority: input.priority,
        totalTargets: targets.length,
        dispatchedCount,
        deferredQuietHoursCount,
        retryBufferedCount,
        degradedModeActive: store.degradedMode.enabled,
      },
      nowIso
    );

    return {
      alertId,
      degradedModeActive: store.degradedMode.enabled,
      totalTargets: targets.length,
      dispatchedCount,
      deferredQuietHoursCount,
      retryBufferedCount,
      deliveries,
      cloudEvent,
    };
  }

  setDegradedMode(actor: ActorContext, input: SetDegradedModeInput): SetDegradedModeResult {
    const store = this.getOrCreateTenantStore(actor.tenantId);
    const nowIso = new Date().toISOString();
    const wasDegraded = store.degradedMode.enabled;

    store.degradedMode = {
      tenantId: actor.tenantId,
      enabled: input.enabled,
      reason: input.enabled ? (input.reason ?? "push_gateway_degraded") : null,
      updatedBy: actor.actorId,
      updatedAt: nowIso,
    };

    let flushedRetryCount = 0;
    if (wasDegraded && !input.enabled && store.retryBuffer.length > 0) {
      const drained = store.retryBuffer.splice(0, store.retryBuffer.length);
      for (const buffered of drained) {
        const flushedAlert: QueuedPushAlert = {
          ...buffered,
          deliveryStatus: "dispatched",
          degradedModeActive: false,
          attemptCount: buffered.attemptCount + 1,
        };
        store.recentAlerts.push(flushedAlert);
        flushedRetryCount += 1;
      }
    }

    const cloudEvent = this.createCloudEvent(
      store,
      actor.tenantId,
      `set_degraded_mode:${input.enabled ? "enabled" : "disabled"}`,
      {
        action: "set_degraded_mode",
        enabled: input.enabled,
        reason: store.degradedMode.reason,
        flushedRetryCount,
        remainingRetryBufferSize: store.retryBuffer.length,
      },
      nowIso
    );

    return {
      state: store.degradedMode,
      flushedRetryCount,
      remainingRetryBufferSize: store.retryBuffer.length,
      cloudEvent,
    };
  }

  getSnapshot(actor: ActorContext, deviceIdFilter?: string): PwaStateSnapshot {
    if (deviceIdFilter !== undefined) {
      this.assertDeviceOwnership(actor.tenantId, deviceIdFilter);
    }
    const store = this.getOrCreateTenantStore(actor.tenantId);

    const cursors = Array.from(store.cursors.values())
      .filter((cursor) => deviceIdFilter === undefined || cursor.deviceId === deviceIdFilter)
      .toSorted((a, b) => a.deviceId.localeCompare(b.deviceId));

    const subscriptions = Array.from(store.subscriptions.values())
      .filter((sub) => deviceIdFilter === undefined || sub.deviceId === deviceIdFilter)
      .toSorted((a, b) => a.deviceId.localeCompare(b.deviceId));

    const allEntities = Array.from(store.entities.values());
    const latestVectorChecksum = computeVectorChecksum(allEntities);

    const totalDispatchedAlerts = store.recentAlerts.filter(
      (alert) => alert.deliveryStatus === "dispatched"
    ).length;
    const totalDeferredQuietHours = store.recentAlerts.filter(
      (alert) => alert.deliveryStatus === "deferred_quiet_hours"
    ).length;

    return {
      featureId: R22_F34_FEATURE_ID,
      contractTier: R22_F34_CONTRACT_TIER,
      contractVersion: R22_F34_CONTRACT_VERSION,
      storageModel: R22_F34_STORAGE_MODEL,
      cloudEventType: R22_F34_CLOUDEVENT_TYPE,
      tenantId: actor.tenantId,
      cursors,
      subscriptions,
      telemetry: {
        totalSubscriptions: subscriptions.length,
        totalCursors: cursors.length,
        totalDispatchedAlerts,
        totalDeferredQuietHours,
        retryBufferSize: store.retryBuffer.length,
        degradedMode: store.degradedMode,
        latestVectorChecksum,
      },
      retryBuffer: [...store.retryBuffer],
      recentAlerts: [...store.recentAlerts],
      recentEvents: [...store.recentEvents],
    };
  }

  reset(): void {
    this.tenants.clear();
    this.deviceOwnerIndex.clear();
  }
}

export function createOfflinePwaSyncService(): OfflinePwaSyncService {
  return new OfflinePwaSyncService();
}

export const defaultOfflinePwaSyncService = createOfflinePwaSyncService();
