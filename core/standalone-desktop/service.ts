import {
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_TIER,
  FEATURE_ID,
  SLA_THRESHOLDS,
  STORAGE_MODEL,
} from "./types";
import type {
  ActorContext,
  DegradedModeState,
  DesktopCloudEvent,
  DesktopKioskDevice,
  DesktopOverviewSnapshot,
  DesktopPlatform,
  DesktopServiceErrorCode,
  EnrollDeviceInput,
  ReleaseUpdateManifest,
  ReleaseVerificationResult,
  RuntimeSlaMetrics,
  SetDegradedModeInput,
  SlaTelemetrySummary,
  SyncVaultCheckpointInput,
  UpdateChannel,
  VerifyReleaseInput,
} from "./types";

const FNV1A_PRIME = 0x01000193;
const FNV1A_SEED_PRIMARY = 0x811c9dc5;
const FNV1A_SEED_SECONDARY = 0x050c5d1f;
const DEFAULT_TAURI_VERSION = "2.2.5";
const DEFAULT_KEY_ROTATION_DAYS = 30;
const DEFAULT_WHISPER_MODEL = "whisper-small.en-q5_1";
const MS_PER_DAY = 86_400_000;

export class DesktopServiceError extends Error {
  readonly code: DesktopServiceErrorCode;
  readonly statusCode: number;

  constructor(code: DesktopServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "DesktopServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeFnv1aDigest(input: string): string {
  const high = fnv1a32(input, FNV1A_SEED_PRIMARY);
  const low = fnv1a32(`${input}|${FEATURE_ID}`, FNV1A_SEED_SECONDARY);
  return `fnv1a-${high}${low}`;
}

export function computeReleaseSignatureDigest(params: {
  readonly platform: DesktopPlatform;
  readonly channel: UpdateChannel;
  readonly version: string;
  readonly signingAuthority: string;
}): string {
  const canonical = [
    CONTRACT_ID,
    params.platform,
    params.channel,
    params.version,
    params.signingAuthority,
  ].join("|");
  return computeFnv1aDigest(canonical);
}

export function evaluateRuntimeSla(coldLaunchMs: number, idleRamMb: number): RuntimeSlaMetrics {
  const violations: string[] = [];
  if (coldLaunchMs >= SLA_THRESHOLDS.maxColdLaunchMs) {
    violations.push(
      `coldLaunchMs (${coldLaunchMs}ms) exceeds SLA ceiling (< ${SLA_THRESHOLDS.maxColdLaunchMs}ms)`
    );
  }
  if (idleRamMb >= SLA_THRESHOLDS.maxIdleRamMb) {
    violations.push(`idleRamMb (${idleRamMb}MB) exceeds SLA ceiling (< ${SLA_THRESHOLDS.maxIdleRamMb}MB)`);
  }
  return {
    coldLaunchMs,
    idleRamMb,
    slaCompliant: violations.length === 0,
    violations,
  };
}

function addDaysIso(isoTimestamp: string, days: number): string {
  const baseMs = Date.parse(isoTimestamp);
  return new Date(baseMs + days * MS_PER_DAY).toISOString();
}

function manifestKey(platform: DesktopPlatform, channel: UpdateChannel): string {
  return `${platform}:${channel}`;
}

function buildSeedManifests(): Map<string, ReleaseUpdateManifest> {
  const platforms: readonly DesktopPlatform[] = ["win11", "macos14", "ubuntu24"];
  const channels: readonly {
    readonly channel: UpdateChannel;
    readonly version: string;
    readonly publishedAt: string;
  }[] = [
    {
      channel: "stable",
      version: "2.4.0",
      publishedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      channel: "canary",
      version: "2.5.0-canary.3",
      publishedAt: "2026-12-15T00:00:00.000Z",
    },
    {
      channel: "airgapped",
      version: "2.4.0-airgap",
      publishedAt: "2026-12-01T00:00:00.000Z",
    },
  ];

  const signingAuthorityByPlatform: Record<DesktopPlatform, string> = {
    win11: "Meridian EV Code Signing CA (Windows Authenticode)",
    macos14: "Meridian Developer ID Application (Apple Notarized)",
    ubuntu24: "Meridian Offline Release Keyring (GPG-4096)",
  };

  const extensionByPlatform: Record<DesktopPlatform, string> = {
    win11: "msi",
    macos14: "dmg",
    ubuntu24: "AppImage",
  };

  const manifests = new Map<string, ReleaseUpdateManifest>();
  for (const platform of platforms) {
    const signingAuthority = signingAuthorityByPlatform[platform];
    const extension = extensionByPlatform[platform];
    for (const entry of channels) {
      const signatureDigest = computeReleaseSignatureDigest({
        platform,
        channel: entry.channel,
        version: entry.version,
        signingAuthority,
      });
      const releaseId = `rel-${platform}-${entry.channel}-${entry.version}`;
      const manifest: ReleaseUpdateManifest = {
        releaseId,
        platform,
        channel: entry.channel,
        version: entry.version,
        artifactUrl: `https://releases.meridian.internal/r22-f39/${entry.channel}/meridian-kiosk-${entry.version}-${platform}.${extension}`,
        signingAuthority,
        notarized: true,
        publishedAt: entry.publishedAt,
        signatureDigest,
      };
      manifests.set(manifestKey(platform, entry.channel), manifest);
    }
  }
  return manifests;
}

export class StandaloneDesktopService {
  private readonly devices = new Map<string, DesktopKioskDevice>();
  private readonly degradedModes = new Map<string, DegradedModeState>();
  private readonly manifests = buildSeedManifests();
  private readonly events: DesktopCloudEvent[] = [];
  private sequence = 0;

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${String(this.sequence).padStart(4, "0")}`;
  }

  private assertValidActor(actor: ActorContext): void {
    if (actor.actorId.trim().length === 0 || actor.tenantId.trim().length === 0 || actor.roles.length === 0) {
      throw new DesktopServiceError("UNAUTHORIZED", 401, "Missing required actor authentication context");
    }
  }

  private assertTenantMatch(actor: ActorContext, targetTenantId: string): void {
    if (actor.tenantId !== targetTenantId) {
      throw new DesktopServiceError("FORBIDDEN", 403, "Cross-tenant access denied by SES-1 ReBAC policy");
    }
  }

  private getTenantDegradedMode(tenantId: string): DegradedModeState {
    const existing = this.degradedModes.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    return {
      policyTag: "SES-2",
      tenantId,
      enabled: false,
      mode: "online_sync",
      reason: null,
      updatedBy: null,
      updatedAt: new Date(0).toISOString(),
    };
  }

  private emitEvent(
    actor: ActorContext,
    subject: string,
    data: Readonly<Record<string, unknown>>
  ): DesktopCloudEvent {
    const event: DesktopCloudEvent = {
      specversion: "1.0",
      id: this.nextId("evt-f39"),
      type: CLOUDEVENT_TYPE,
      source: `/fmgmake/${STORAGE_MODEL}`,
      subject,
      time: new Date().toISOString(),
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      data,
    };
    this.events.push(event);
    return event;
  }

  private computeSlaTelemetry(tenantDevices: readonly DesktopKioskDevice[]): SlaTelemetrySummary {
    const active = tenantDevices.filter((device) => device.status !== "decommissioned");
    if (active.length === 0) {
      return {
        totalActiveDevices: 0,
        compliantDevices: 0,
        nonCompliantDevices: 0,
        averageColdLaunchMs: 0,
        maxColdLaunchMs: 0,
        averageIdleRamMb: 0,
        maxIdleRamMb: 0,
        thresholds: SLA_THRESHOLDS,
      };
    }

    let compliantDevices = 0;
    let totalColdLaunchMs = 0;
    let maxColdLaunchMs = 0;
    let totalIdleRamMb = 0;
    let maxIdleRamMb = 0;

    for (const device of active) {
      if (device.runtimeSla.slaCompliant) {
        compliantDevices += 1;
      }
      totalColdLaunchMs += device.runtimeSla.coldLaunchMs;
      if (device.runtimeSla.coldLaunchMs > maxColdLaunchMs) {
        maxColdLaunchMs = device.runtimeSla.coldLaunchMs;
      }
      totalIdleRamMb += device.runtimeSla.idleRamMb;
      if (device.runtimeSla.idleRamMb > maxIdleRamMb) {
        maxIdleRamMb = device.runtimeSla.idleRamMb;
      }
    }

    return {
      totalActiveDevices: active.length,
      compliantDevices,
      nonCompliantDevices: active.length - compliantDevices,
      averageColdLaunchMs: Math.round(totalColdLaunchMs / active.length),
      maxColdLaunchMs,
      averageIdleRamMb: Math.round(totalIdleRamMb / active.length),
      maxIdleRamMb,
      thresholds: SLA_THRESHOLDS,
    };
  }

  getOverview(
    actor: ActorContext,
    options?: {
      readonly tenantId?: string;
      readonly deviceId?: string;
    }
  ): DesktopOverviewSnapshot {
    this.assertValidActor(actor);

    if (options?.tenantId !== undefined) {
      this.assertTenantMatch(actor, options.tenantId);
    }

    let scopedDevices: DesktopKioskDevice[];
    if (options?.deviceId !== undefined) {
      const device = this.devices.get(options.deviceId);
      if (device === undefined) {
        throw new DesktopServiceError(
          "NOT_FOUND",
          404,
          `Desktop kiosk device '${options.deviceId}' was not found`
        );
      }
      this.assertTenantMatch(actor, device.tenantId);
      scopedDevices = [device];
    } else {
      scopedDevices = Array.from(this.devices.values())
        .filter((device) => device.tenantId === actor.tenantId)
        .toSorted((a, b) => a.deviceId.localeCompare(b.deviceId));
    }

    const updateManifests = Array.from(this.manifests.values()).toSorted((a, b) =>
      a.releaseId.localeCompare(b.releaseId)
    );

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractId: CONTRACT_ID,
      storageModel: STORAGE_MODEL,
      tenantId: actor.tenantId,
      degradedMode: this.getTenantDegradedMode(actor.tenantId),
      devices: scopedDevices,
      updateManifests,
      slaTelemetry: this.computeSlaTelemetry(scopedDevices),
    };
  }

  enrollDevice(
    actor: ActorContext,
    input: EnrollDeviceInput
  ): {
    readonly device: DesktopKioskDevice;
    readonly event: DesktopCloudEvent;
  } {
    this.assertValidActor(actor);

    const deviceId =
      input.deviceId !== undefined && input.deviceId.trim().length > 0
        ? input.deviceId.trim()
        : this.nextId("kiosk-f39");

    const existing = this.devices.get(deviceId);
    if (existing !== undefined) {
      this.assertTenantMatch(actor, existing.tenantId);
      throw new DesktopServiceError(
        "CONFLICT",
        409,
        `Desktop kiosk device '${deviceId}' is already enrolled`
      );
    }

    const now = new Date().toISOString();
    const degradedMode = this.getTenantDegradedMode(actor.tenantId);
    const keyRotationDays = input.keyRotationDays ?? DEFAULT_KEY_ROTATION_DAYS;
    const keyId = `own19-key-${deviceId}-r1`;
    const vaultChecksum = computeFnv1aDigest(`${actor.tenantId}|${deviceId}|${keyId}|1`);
    const runtimeSla = evaluateRuntimeSla(input.coldLaunchMs, input.idleRamMb);

    const device: DesktopKioskDevice = {
      deviceId,
      tenantId: actor.tenantId,
      label: input.label.trim(),
      platform: input.platform,
      tauriVersion: input.tauriVersion ?? DEFAULT_TAURI_VERSION,
      appVersion: input.appVersion.trim(),
      updateChannel: input.updateChannel,
      deploymentRole: input.deploymentRole,
      operatingMode: degradedMode.enabled ? "strict_offline_kiosk_vault" : "online_sync",
      status: degradedMode.enabled ? "degraded_offline" : "active",
      enrolledBy: actor.actorId,
      enrolledAt: now,
      updatedAt: now,
      sqlCipherVault: {
        ownershipTag: "OWN-19",
        keyId,
        cipherSuite: "AES-256-CBC-HMAC-SHA512",
        rotationEpoch: 1,
        keyRotationDays,
        lastRotatedAt: now,
        nextRotationDueAt: addDaysIso(now, keyRotationDays),
        vaultChecksum,
      },
      whisperQueue: {
        pipelineTag: "R10",
        whisperModel: input.whisperModel ?? DEFAULT_WHISPER_MODEL,
        pendingRecordings: input.pendingRecordings ?? 0,
        processedRecordings: 0,
        failedRecordings: 0,
        queuedAudioSeconds: input.queuedAudioSeconds ?? 0,
        lastSyncCheckpointAt: null,
      },
      runtimeSla,
    };

    this.devices.set(deviceId, device);
    const event = this.emitEvent(actor, `device/${deviceId}/enrolled`, {
      action: "enroll_device",
      deviceId,
      platform: device.platform,
      updateChannel: device.updateChannel,
      slaCompliant: runtimeSla.slaCompliant,
      operatingMode: device.operatingMode,
    });

    return { device, event };
  }

  verifyRelease(
    actor: ActorContext,
    input: VerifyReleaseInput
  ): {
    readonly verification: ReleaseVerificationResult;
    readonly event: DesktopCloudEvent;
  } {
    this.assertValidActor(actor);

    const manifest = this.manifests.get(manifestKey(input.platform, input.channel));
    if (manifest === undefined) {
      throw new DesktopServiceError(
        "NOT_FOUND",
        404,
        `No release manifest found for ${input.platform} on channel ${input.channel}`
      );
    }

    const degradedMode = this.getTenantDegradedMode(actor.tenantId);
    const reasons: string[] = [];
    const offlineFallbackBlocked = degradedMode.enabled && input.channel !== "airgapped";

    if (offlineFallbackBlocked) {
      reasons.push("SES-2 strict offline kiosk vault mode blocks non-airgapped release updates");
    }
    if (input.version !== manifest.version) {
      reasons.push(`Version mismatch: expected '${manifest.version}', received '${input.version}'`);
    }
    if (!input.notarized || !manifest.notarized) {
      reasons.push("Release artifact is not signed and notarized");
    }
    if (input.signatureDigest !== manifest.signatureDigest) {
      reasons.push("Deterministic FNV-1a release signature digest mismatch");
    }

    const verification: ReleaseVerificationResult = {
      verified: reasons.length === 0,
      platform: input.platform,
      channel: input.channel,
      version: input.version,
      expectedDigest: manifest.signatureDigest,
      providedDigest: input.signatureDigest,
      notarized: input.notarized && manifest.notarized,
      offlineFallbackBlocked,
      reasons,
      verifiedAt: new Date().toISOString(),
    };

    const event = this.emitEvent(actor, `release/${input.platform}/${input.channel}`, {
      action: "verify_release",
      platform: input.platform,
      channel: input.channel,
      version: input.version,
      verified: verification.verified,
      offlineFallbackBlocked,
    });

    return { verification, event };
  }

  syncVaultCheckpoint(
    actor: ActorContext,
    input: SyncVaultCheckpointInput
  ): {
    readonly device: DesktopKioskDevice;
    readonly event: DesktopCloudEvent;
  } {
    this.assertValidActor(actor);

    const existing = this.devices.get(input.deviceId);
    if (existing === undefined) {
      throw new DesktopServiceError(
        "NOT_FOUND",
        404,
        `Desktop kiosk device '${input.deviceId}' was not found`
      );
    }
    this.assertTenantMatch(actor, existing.tenantId);

    if (existing.status === "decommissioned") {
      throw new DesktopServiceError(
        "CONFLICT",
        409,
        `Desktop kiosk device '${input.deviceId}' is decommissioned`
      );
    }

    const now = new Date().toISOString();
    const shouldRotate = input.rotateVaultKey === true;
    const nextEpoch = shouldRotate
      ? existing.sqlCipherVault.rotationEpoch + 1
      : existing.sqlCipherVault.rotationEpoch;
    const nextKeyId = shouldRotate
      ? `own19-key-${existing.deviceId}-r${nextEpoch}`
      : existing.sqlCipherVault.keyId;

    const updatedVault = {
      ...existing.sqlCipherVault,
      keyId: nextKeyId,
      rotationEpoch: nextEpoch,
      lastRotatedAt: shouldRotate ? now : existing.sqlCipherVault.lastRotatedAt,
      nextRotationDueAt: shouldRotate
        ? addDaysIso(now, existing.sqlCipherVault.keyRotationDays)
        : existing.sqlCipherVault.nextRotationDueAt,
      vaultChecksum: computeFnv1aDigest(
        `${existing.tenantId}|${existing.deviceId}|${nextKeyId}|${nextEpoch}`
      ),
    };

    const updatedWhisperQueue = {
      ...existing.whisperQueue,
      pendingRecordings: input.pendingRecordings ?? existing.whisperQueue.pendingRecordings,
      processedRecordings: existing.whisperQueue.processedRecordings + (input.processedRecordingsDelta ?? 0),
      failedRecordings: existing.whisperQueue.failedRecordings + (input.failedRecordingsDelta ?? 0),
      queuedAudioSeconds: input.queuedAudioSeconds ?? existing.whisperQueue.queuedAudioSeconds,
      lastSyncCheckpointAt: now,
    };

    const updatedRuntimeSla = evaluateRuntimeSla(
      input.coldLaunchMs ?? existing.runtimeSla.coldLaunchMs,
      input.idleRamMb ?? existing.runtimeSla.idleRamMb
    );

    const updatedDevice: DesktopKioskDevice = {
      ...existing,
      updatedAt: now,
      sqlCipherVault: updatedVault,
      whisperQueue: updatedWhisperQueue,
      runtimeSla: updatedRuntimeSla,
    };

    this.devices.set(existing.deviceId, updatedDevice);

    const event = this.emitEvent(actor, `device/${existing.deviceId}/vault-checkpoint`, {
      action: "sync_vault_checkpoint",
      deviceId: existing.deviceId,
      rotatedVaultKey: shouldRotate,
      rotationEpoch: updatedVault.rotationEpoch,
      pendingRecordings: updatedWhisperQueue.pendingRecordings,
      processedRecordings: updatedWhisperQueue.processedRecordings,
      slaCompliant: updatedRuntimeSla.slaCompliant,
    });

    return { device: updatedDevice, event };
  }

  setDegradedMode(
    actor: ActorContext,
    input: SetDegradedModeInput
  ): {
    readonly degradedMode: DegradedModeState;
    readonly affectedDevices: number;
    readonly event: DesktopCloudEvent;
  } {
    this.assertValidActor(actor);

    const now = new Date().toISOString();
    const targetMode = input.enabled ? "strict_offline_kiosk_vault" : "online_sync";
    const degradedMode: DegradedModeState = {
      policyTag: "SES-2",
      tenantId: actor.tenantId,
      enabled: input.enabled,
      mode: targetMode,
      reason: input.reason.trim(),
      updatedBy: actor.actorId,
      updatedAt: now,
    };
    this.degradedModes.set(actor.tenantId, degradedMode);

    let affectedDevices = 0;
    for (const [id, device] of this.devices.entries()) {
      if (device.tenantId === actor.tenantId && device.status !== "decommissioned") {
        const updated: DesktopKioskDevice = {
          ...device,
          operatingMode: targetMode,
          status: input.enabled ? "degraded_offline" : "active",
          updatedAt: now,
        };
        this.devices.set(id, updated);
        affectedDevices += 1;
      }
    }

    const event = this.emitEvent(actor, `tenant/${actor.tenantId}/ses-2`, {
      action: "set_degraded_mode",
      enabled: input.enabled,
      mode: targetMode,
      reason: degradedMode.reason,
      affectedDevices,
    });

    return { degradedMode, affectedDevices, event };
  }

  decommissionDevice(
    actor: ActorContext,
    deviceId: string
  ): {
    readonly device: DesktopKioskDevice;
    readonly event: DesktopCloudEvent;
  } {
    this.assertValidActor(actor);

    const existing = this.devices.get(deviceId);
    if (existing === undefined) {
      throw new DesktopServiceError("NOT_FOUND", 404, `Desktop kiosk device '${deviceId}' was not found`);
    }
    this.assertTenantMatch(actor, existing.tenantId);

    const now = new Date().toISOString();
    const decommissioned: DesktopKioskDevice = {
      ...existing,
      status: "decommissioned",
      operatingMode: "strict_offline_kiosk_vault",
      updatedAt: now,
    };
    this.devices.set(deviceId, decommissioned);

    const event = this.emitEvent(actor, `device/${deviceId}/decommissioned`, {
      action: "decommission_device",
      deviceId,
      platform: decommissioned.platform,
    });

    return { device: decommissioned, event };
  }

  getEvents(actor: ActorContext): readonly DesktopCloudEvent[] {
    this.assertValidActor(actor);
    return this.events.filter((event) => event.tenantId === actor.tenantId);
  }

  reset(): void {
    this.devices.clear();
    this.degradedModes.clear();
    this.events.length = 0;
    this.sequence = 0;
  }
}
