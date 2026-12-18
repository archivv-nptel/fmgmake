import { beforeEach, describe, expect, it } from "vitest";
import {
  PwaServiceError,
  R22_F34_CLOUDEVENT_TYPE,
  R22_F34_STORAGE_MODEL,
  createOfflinePwaSyncService,
  fnv1a32Hex,
  isWithinQuietHours,
} from "./index";
import type { ActorContext, OfflinePwaSyncService } from "./index";

const TENANT_A_ACTOR: ActorContext = {
  actorId: "actor-a1",
  tenantId: "tenant-alpha",
  roles: ["operator", "admin"],
};

const TENANT_B_ACTOR: ActorContext = {
  actorId: "actor-b1",
  tenantId: "tenant-beta",
  roles: ["operator"],
};

describe("OfflinePwaSyncService (R22-F34)", () => {
  let service: OfflinePwaSyncService;

  beforeEach(() => {
    service = createOfflinePwaSyncService();
  });

  it("tracks monotonic sync cursors and computes deterministic FNV-1a vector checksums", () => {
    const firstBatch = service.syncDeltaBatch(TENANT_A_ACTOR, {
      deviceId: "dev-ios-01",
      clientCursor: 0,
      deltas: [
        {
          mutationId: "mut-1",
          entityType: "work_order",
          entityId: "wo-100",
          operation: "upsert",
          clientTimestampMs: 1_700_000_001_000,
          payload: { status: "open", priority: 2 },
        },
        {
          mutationId: "mut-2",
          entityType: "work_order",
          entityId: "wo-101",
          operation: "upsert",
          clientTimestampMs: 1_700_000_002_000,
          payload: { status: "assigned", priority: 1 },
        },
      ],
    });

    expect(firstBatch.acknowledged).toBe(true);
    expect(firstBatch.cursor.storageModel).toBe(R22_F34_STORAGE_MODEL);
    expect(firstBatch.cursor.serverCursor).toBe(2);
    expect(firstBatch.cursor.appliedCount).toBe(2);
    expect(firstBatch.cursor.vectorChecksum).toMatch(/^[0-9a-f]{8}$/);
    expect(firstBatch.cloudEvent.type).toBe(R22_F34_CLOUDEVENT_TYPE);

    const replayBatch = service.syncDeltaBatch(TENANT_A_ACTOR, {
      deviceId: "dev-ios-01",
      clientCursor: 0,
      deltas: [
        {
          mutationId: "mut-1",
          entityType: "work_order",
          entityId: "wo-100",
          operation: "upsert",
          clientTimestampMs: 1_700_000_001_000,
          payload: { status: "open", priority: 2 },
        },
      ],
    });

    expect(replayBatch.cursor.serverCursor).toBe(2);
    expect(replayBatch.cursor.duplicateCount).toBe(1);
    expect(replayBatch.cursor.vectorChecksum).toBe(firstBatch.cursor.vectorChecksum);
    expect(replayBatch.outcomes[0]?.status).toBe("duplicate_ignored");
    expect(fnv1a32Hex("deterministic-check")).toBe(fnv1a32Hex("deterministic-check"));
  });

  it("resolves concurrent conflicts with last-write-wins and deterministic tie-breaking", () => {
    service.syncDeltaBatch(TENANT_A_ACTOR, {
      deviceId: "dev-1",
      clientCursor: 0,
      deltas: [
        {
          mutationId: "mut-newer",
          entityType: "checklist",
          entityId: "chk-42",
          operation: "upsert",
          clientTimestampMs: 1_700_000_050_000,
          payload: { step: "inspected", notes: "newer write" },
        },
      ],
    });

    const staleResult = service.syncDeltaBatch(TENANT_A_ACTOR, {
      deviceId: "dev-2",
      clientCursor: 0,
      deltas: [
        {
          mutationId: "mut-older",
          entityType: "checklist",
          entityId: "chk-42",
          operation: "upsert",
          clientTimestampMs: 1_700_000_010_000,
          payload: { step: "draft", notes: "stale write" },
        },
      ],
    });

    expect(staleResult.outcomes[0]?.status).toBe("conflict_resolved_server_wins");
    expect(staleResult.outcomes[0]?.winningRecord.lastMutationId).toBe("mut-newer");
    expect(staleResult.cursor.conflictCount).toBe(1);
    expect(staleResult.cursor.serverCursor).toBe(1);
  });

  it("enforces quiet hours for non-critical push alerts while allowing critical bypass and R08 encryption", () => {
    service.registerPushSubscription(TENANT_A_ACTOR, {
      deviceId: "dev-night-01",
      endpoint: "https://push.example.com/sub/night-01",
      keys: { p256dh: "p256dh-key-0001", auth: "auth-0001" },
      platform: "android_pwa",
      quietHours: { enabled: true, startHourUtc: 22, endHourUtc: 6 },
      r08EncryptedEnvelopeEnabled: true,
    });

    expect(
      isWithinQuietHours({ enabled: true, startHourUtc: 22, endHourUtc: 6 }, "2026-12-18T23:30:00.000Z")
    ).toBe(true);
    expect(
      isWithinQuietHours({ enabled: true, startHourUtc: 22, endHourUtc: 6 }, "2026-12-18T12:00:00.000Z")
    ).toBe(false);

    const normalDuringQuiet = service.dispatchPushAlert(TENANT_A_ACTOR, {
      title: "Shift summary ready",
      body: "Review daily offline checklist.",
      priority: "normal",
      r08EncryptedEnvelope: true,
      r08KeyId: "r08-key-alpha",
      evaluatedAtIso: "2026-12-18T23:15:00.000Z",
    });

    expect(normalDuringQuiet.deferredQuietHoursCount).toBe(1);
    expect(normalDuringQuiet.dispatchedCount).toBe(0);
    expect(normalDuringQuiet.deliveries[0]?.deliveryStatus).toBe("deferred_quiet_hours");
    expect(normalDuringQuiet.deliveries[0]?.r08EncryptedEnvelope).toBe(true);
    expect(normalDuringQuiet.deliveries[0]?.titlePreview).toBe("[R08_ENCRYPTED_ENVELOPE]");

    const criticalDuringQuiet = service.dispatchPushAlert(TENANT_A_ACTOR, {
      title: "Safety stop triggered",
      body: "Immediate operator acknowledgement required.",
      priority: "critical",
      r08EncryptedEnvelope: true,
      evaluatedAtIso: "2026-12-18T23:20:00.000Z",
    });

    expect(criticalDuringQuiet.dispatchedCount).toBe(1);
    expect(criticalDuringQuiet.deferredQuietHoursCount).toBe(0);
    expect(criticalDuringQuiet.deliveries[0]?.deliveryStatus).toBe("dispatched");
  });

  it("queues push alerts into retry buffer during SES-2 degraded mode while continuing delta sync acknowledgements", () => {
    service.registerPushSubscription(TENANT_A_ACTOR, {
      deviceId: "dev-field-01",
      endpoint: "https://push.example.com/sub/field-01",
      keys: { p256dh: "p256dh-key-field", auth: "auth-field" },
      platform: "ios_pwa",
    });

    const degraded = service.setDegradedMode(TENANT_A_ACTOR, {
      enabled: true,
      reason: "upstream_web_push_503",
    });
    expect(degraded.state.enabled).toBe(true);

    const bufferedAlert = service.dispatchPushAlert(TENANT_A_ACTOR, {
      title: "Dispatch queued",
      body: "Held in local retry buffer during push outage.",
      priority: "high",
      evaluatedAtIso: "2026-12-18T10:00:00.000Z",
    });

    expect(bufferedAlert.degradedModeActive).toBe(true);
    expect(bufferedAlert.retryBufferedCount).toBe(1);
    expect(bufferedAlert.deliveries[0]?.deliveryStatus).toBe("queued_retry_buffer");

    const syncWhileDegraded = service.syncDeltaBatch(TENANT_A_ACTOR, {
      deviceId: "dev-field-01",
      clientCursor: 0,
      deltas: [
        {
          mutationId: "mut-degraded-1",
          entityType: "inspection",
          entityId: "insp-9",
          operation: "upsert",
          clientTimestampMs: 1_700_000_100_000,
          payload: { passed: true },
        },
      ],
    });
    expect(syncWhileDegraded.acknowledged).toBe(true);
    expect(syncWhileDegraded.degradedModeActive).toBe(true);
    expect(syncWhileDegraded.cursor.serverCursor).toBe(1);

    const recovered = service.setDegradedMode(TENANT_A_ACTOR, { enabled: false });
    expect(recovered.state.enabled).toBe(false);
    expect(recovered.flushedRetryCount).toBe(1);
    expect(recovered.remainingRetryBufferSize).toBe(0);
  });

  it("enforces cross-tenant device isolation and supports push subscription revocation", () => {
    service.registerPushSubscription(TENANT_A_ACTOR, {
      deviceId: "dev-shared-id-probe",
      endpoint: "https://push.example.com/sub/alpha",
      keys: { p256dh: "p256dh-key-alpha", auth: "auth-alpha" },
    });

    expect(() => service.revokePushSubscription(TENANT_B_ACTOR, "dev-shared-id-probe")).toThrowError(
      PwaServiceError
    );

    const revoked = service.revokePushSubscription(TENANT_A_ACTOR, "dev-shared-id-probe");
    expect(revoked.revoked).toBe(true);
    expect(revoked.deviceId).toBe("dev-shared-id-probe");

    const snapshot = service.getSnapshot(TENANT_A_ACTOR);
    expect(snapshot.subscriptions).toHaveLength(0);
  });
});
