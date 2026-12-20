import { derivePurposeKeyHex, encryptAes256Gcm, sha256Hex } from "../crypto";
import type { F39DesktopVaultSyncRecord, F39DesktopVaultSyncRepository } from "./prisma-repositories";
import { BATCH8_CONTRACTS, type CloudEventEnvelope, type F39DesktopAppInput } from "./schemas";

export interface F39DesktopSyncResult {
  readonly record: F39DesktopVaultSyncRecord;
  readonly conflictDetected: boolean;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly kioskDeviceId: string;
    readonly deltaCursorSeq: number;
    readonly conflictCount: number;
    readonly status: string;
  }>;
}

export async function processDesktopVaultSync(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F39DesktopAppInput;
  readonly encryptionSecret: string;
  readonly repository: F39DesktopVaultSyncRepository;
}): Promise<F39DesktopSyncResult> {
  const degraded = Boolean(params.input.simulateOfflineKiosk);
  const previous = await params.repository.findLatestByDevice(params.tenantId, params.input.kioskDeviceId);
  const previousSeq = previous?.deltaCursorSeq ?? 0;
  const conflictDetected = params.input.clientCursorSeq < previousSeq;
  const conflictCount = conflictDetected ? 1 : 0;
  const deltaCursorSeq = degraded ? previousSeq : Math.max(previousSeq, params.input.clientCursorSeq) + 1;

  const aesKey = await derivePurposeKeyHex(params.encryptionSecret, "aes-encryption");
  const encryptedVault = await encryptAes256Gcm(aesKey, params.input.vaultDeltaPayload);
  const vaultCipherB64 = Buffer.from(`${encryptedVault.ivHex}:${encryptedVault.cipherHex}`, "utf8").toString(
    "base64"
  );
  const vaultChecksumHex = await sha256Hex(
    `${params.tenantId}|${params.input.kioskDeviceId}|${String(deltaCursorSeq)}|${params.input.vaultDeltaPayload}`
  );

  let status = "synced_encrypted_vault";
  if (degraded) {
    status = "queued_offline_kiosk";
  } else if (conflictDetected) {
    status = "reconciled_with_conflict_diff";
  }

  const cloudEventId = `evt_f39_${crypto.randomUUID()}`;
  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    kioskDeviceId: params.input.kioskDeviceId,
    osPlatform: params.input.osPlatform,
    kioskAutoResetSec: params.input.kioskAutoResetSec,
    vaultCipherB64,
    deltaCursorSeq,
    conflictCount,
    vaultChecksumHex,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly kioskDeviceId: string;
    readonly deltaCursorSeq: number;
    readonly conflictCount: number;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH8_CONTRACTS.f39.routeSlug}`,
    type: BATCH8_CONTRACTS.f39.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      kioskDeviceId: record.kioskDeviceId,
      deltaCursorSeq: record.deltaCursorSeq,
      conflictCount: record.conflictCount,
      status: record.status,
    },
  };

  return { record, conflictDetected, degraded, cloudEvent };
}

export async function getDesktopVaultSyncById(
  tenantId: string,
  id: string,
  repository: F39DesktopVaultSyncRepository
): Promise<F39DesktopVaultSyncRecord | null> {
  const records = await repository.listByTenant(tenantId, 1000);
  const match = records.find((record) => record.id === id && record.tenantId === tenantId);
  return match ?? null;
}
