import { derivePurposeKeyHex, encryptAes256Gcm, sha256Hex } from "../crypto";
import type { F34MobileSyncCursorRecord, F34MobileSyncCursorRepository } from "./prisma-repositories";
import { BATCH7_CONTRACTS, type CloudEventEnvelope, type F34PwaSyncInput } from "./schemas";

export interface F34PwaSyncResult {
  readonly record: F34MobileSyncCursorRecord;
  readonly serviceWorkerUrl: string;
  readonly manifestUrl: string;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly deviceId: string;
    readonly syncCursorSeq: number;
    readonly status: string;
  }>;
}

export async function processPwaOfflineSync(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F34PwaSyncInput;
  readonly encryptionSecret: string;
  readonly repository: F34MobileSyncCursorRepository;
}): Promise<F34PwaSyncResult> {
  const degraded = Boolean(params.input.simulateOfflineQueueDegraded);
  const previous = await params.repository.findLatestByDevice(params.tenantId, params.input.deviceId);
  const baseSeq = Math.max(previous?.syncCursorSeq ?? 0, params.input.lastCursorSeq);
  const appliedMutationsCount = degraded ? 0 : params.input.mutations.length;
  const syncCursorSeq = baseSeq + appliedMutationsCount;
  const offlineQueueDepth = degraded ? params.input.mutations.length : 0;

  let encryptedPushSubB64: string | null = null;
  if (params.input.pushSubscriptionJson) {
    const aesKey = await derivePurposeKeyHex(params.encryptionSecret, "aes-encryption");
    const encryptedPushSub = await encryptAes256Gcm(aesKey, params.input.pushSubscriptionJson);
    encryptedPushSubB64 = Buffer.from(
      `${encryptedPushSub.ivHex}:${encryptedPushSub.cipherHex}`,
      "utf8"
    ).toString("base64");
  }

  const cursorDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.deviceId}|${String(syncCursorSeq)}|${params.input.mutations.map((m) => m.mutationId).join(",")}`
  );
  const status = degraded ? "queued_offline_fallback" : "synced_monotonic";
  const cloudEventId = `evt_f34_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    deviceId: params.input.deviceId,
    syncCursorSeq,
    appliedMutationsCount,
    encryptedPushSubB64,
    serviceWorkerVersion: params.input.serviceWorkerVersion,
    offlineQueueDepth,
    cursorDigestHex,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly deviceId: string;
    readonly syncCursorSeq: number;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH7_CONTRACTS.f34.routeSlug}`,
    type: BATCH7_CONTRACTS.f34.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      deviceId: record.deviceId,
      syncCursorSeq: record.syncCursorSeq,
      status: record.status,
    },
  };

  return {
    record,
    serviceWorkerUrl: "/fmgmake-sw.js",
    manifestUrl: "/fmgmake-manifest.webmanifest",
    degraded,
    cloudEvent,
  };
}

export async function getMobileSyncCursorById(
  tenantId: string,
  id: string,
  repository: F34MobileSyncCursorRepository
): Promise<F34MobileSyncCursorRecord | null> {
  const rows = await repository.listByTenant(tenantId, 100);
  const match = rows.find((row) => row.id === id);
  if (!match || match.tenantId !== tenantId) {
    return null;
  }
  return match;
}
