import { beforeEach, describe, expect, it } from "vitest";
import {
  CLOUDEVENT_TYPE,
  DesktopServiceError,
  FEATURE_ID,
  STORAGE_MODEL,
  StandaloneDesktopService,
  computeFnv1aDigest,
} from "./index";
import type { ActorContext } from "./index";

const TENANT_A_ACTOR: ActorContext = {
  actorId: "operator-alpha",
  tenantId: "tenant-alpha",
  roles: ["kiosk_admin", "field_researcher"],
};

const TENANT_B_ACTOR: ActorContext = {
  actorId: "operator-beta",
  tenantId: "tenant-beta",
  roles: ["kiosk_admin"],
};

describe("StandaloneDesktopService (R22-F39)", () => {
  let service: StandaloneDesktopService;

  beforeEach(() => {
    service = new StandaloneDesktopService();
  });

  it("enrolls a Tauri 2 desktop kiosk with OWN-19 SQLCipher vault, R10 Whisper queue, and compliant SLA", () => {
    const { device, event } = service.enrollDevice(TENANT_A_ACTOR, {
      deviceId: "kiosk-clinic-01",
      label: "Rural Clinic Kiosk 01",
      platform: "ubuntu24",
      appVersion: "2.4.0",
      updateChannel: "stable",
      deploymentRole: "clinical_kiosk",
      coldLaunchMs: 920,
      idleRamMb: 134,
      pendingRecordings: 3,
      queuedAudioSeconds: 185,
    });

    expect(device.deviceId).toBe("kiosk-clinic-01");
    expect(device.platform).toBe("ubuntu24");
    expect(device.operatingMode).toBe("online_sync");
    expect(device.sqlCipherVault.ownershipTag).toBe("OWN-19");
    expect(device.sqlCipherVault.rotationEpoch).toBe(1);
    expect(device.sqlCipherVault.vaultChecksum.startsWith("fnv1a-")).toBe(true);
    expect(device.whisperQueue.pipelineTag).toBe("R10");
    expect(device.whisperQueue.pendingRecordings).toBe(3);
    expect(device.runtimeSla.slaCompliant).toBe(true);
    expect(device.runtimeSla.violations).toHaveLength(0);
    expect(event.type).toBe(CLOUDEVENT_TYPE);
    expect(event.source).toBe(`/fmgmake/${STORAGE_MODEL}`);
  });

  it("detects runtime performance SLA breaches (coldLaunchMs >= 1500 or idleRamMb >= 180)", () => {
    const { device } = service.enrollDevice(TENANT_A_ACTOR, {
      deviceId: "kiosk-slow-01",
      label: "Legacy Field Laptop",
      platform: "win11",
      appVersion: "2.4.0",
      updateChannel: "canary",
      deploymentRole: "field_research",
      coldLaunchMs: 1620,
      idleRamMb: 195,
    });

    expect(device.runtimeSla.slaCompliant).toBe(false);
    expect(device.runtimeSla.violations).toHaveLength(2);

    const overview = service.getOverview(TENANT_A_ACTOR);
    expect(overview.featureId).toBe(FEATURE_ID);
    expect(overview.slaTelemetry.totalActiveDevices).toBe(1);
    expect(overview.slaTelemetry.compliantDevices).toBe(0);
    expect(overview.slaTelemetry.nonCompliantDevices).toBe(1);
    expect(overview.slaTelemetry.maxColdLaunchMs).toBe(1620);
    expect(overview.slaTelemetry.maxIdleRamMb).toBe(195);
  });

  it("verifies signed/notarized update channels with deterministic FNV-1a digest and rejects tampered digests", () => {
    const overview = service.getOverview(TENANT_A_ACTOR);
    const macStable = overview.updateManifests.find(
      (m) => m.platform === "macos14" && m.channel === "stable"
    );
    expect(macStable).toBeDefined();
    if (macStable === undefined) {
      return;
    }

    const valid = service.verifyRelease(TENANT_A_ACTOR, {
      platform: "macos14",
      channel: "stable",
      version: macStable.version,
      signatureDigest: macStable.signatureDigest,
      notarized: true,
    });
    expect(valid.verification.verified).toBe(true);
    expect(valid.verification.reasons).toHaveLength(0);

    const tampered = service.verifyRelease(TENANT_A_ACTOR, {
      platform: "macos14",
      channel: "stable",
      version: macStable.version,
      signatureDigest: computeFnv1aDigest("tampered-binary"),
      notarized: true,
    });
    expect(tampered.verification.verified).toBe(false);
    expect(tampered.verification.reasons[0]).toContain("FNV-1a");
  });

  it("rotates OWN-19 SQLCipher vault keys and updates R10 Whisper transcription queue on checkpoint sync", () => {
    const enrolled = service.enrollDevice(TENANT_A_ACTOR, {
      deviceId: "kiosk-field-02",
      label: "Field Survey Tablet",
      platform: "macos14",
      appVersion: "2.4.0",
      updateChannel: "airgapped",
      deploymentRole: "field_research",
      coldLaunchMs: 1100,
      idleRamMb: 145,
      pendingRecordings: 5,
      queuedAudioSeconds: 300,
    });

    const synced = service.syncVaultCheckpoint(TENANT_A_ACTOR, {
      deviceId: "kiosk-field-02",
      rotateVaultKey: true,
      processedRecordingsDelta: 4,
      pendingRecordings: 1,
      queuedAudioSeconds: 60,
      coldLaunchMs: 1050,
      idleRamMb: 140,
    });

    expect(synced.device.sqlCipherVault.rotationEpoch).toBe(2);
    expect(synced.device.sqlCipherVault.keyId).toBe("own19-key-kiosk-field-02-r2");
    expect(synced.device.sqlCipherVault.vaultChecksum).not.toBe(enrolled.device.sqlCipherVault.vaultChecksum);
    expect(synced.device.whisperQueue.processedRecordings).toBe(4);
    expect(synced.device.whisperQueue.pendingRecordings).toBe(1);
    expect(synced.device.whisperQueue.lastSyncCheckpointAt).not.toBeNull();
  });

  it("switches enrolled devices into SES-2 strict offline kiosk vault mode and blocks non-airgapped updates", () => {
    service.enrollDevice(TENANT_A_ACTOR, {
      deviceId: "kiosk-offline-01",
      label: "Clinic Intake Terminal",
      platform: "win11",
      appVersion: "2.4.0",
      updateChannel: "stable",
      deploymentRole: "clinical_kiosk",
      coldLaunchMs: 850,
      idleRamMb: 120,
    });

    const degraded = service.setDegradedMode(TENANT_A_ACTOR, {
      enabled: true,
      reason: "Regional WAN outage — enforce strict offline kiosk vault",
    });

    expect(degraded.degradedMode.enabled).toBe(true);
    expect(degraded.degradedMode.mode).toBe("strict_offline_kiosk_vault");
    expect(degraded.affectedDevices).toBe(1);

    const overview = service.getOverview(TENANT_A_ACTOR);
    expect(overview.devices[0]?.operatingMode).toBe("strict_offline_kiosk_vault");
    expect(overview.devices[0]?.status).toBe("degraded_offline");

    const winStable = overview.updateManifests.find((m) => m.platform === "win11" && m.channel === "stable");
    expect(winStable).toBeDefined();
    if (winStable === undefined) {
      return;
    }

    const blockedRelease = service.verifyRelease(TENANT_A_ACTOR, {
      platform: "win11",
      channel: "stable",
      version: winStable.version,
      signatureDigest: winStable.signatureDigest,
      notarized: true,
    });
    expect(blockedRelease.verification.verified).toBe(false);
    expect(blockedRelease.verification.offlineFallbackBlocked).toBe(true);
  });

  it("enforces SES-1 ReBAC tenant isolation and allows tenant-owned decommissioning", () => {
    service.enrollDevice(TENANT_A_ACTOR, {
      deviceId: "kiosk-isolated-01",
      label: "Tenant Alpha Kiosk",
      platform: "ubuntu24",
      appVersion: "2.4.0",
      updateChannel: "stable",
      deploymentRole: "clinical_kiosk",
      coldLaunchMs: 900,
      idleRamMb: 130,
    });

    expect(() => service.getOverview(TENANT_B_ACTOR, { deviceId: "kiosk-isolated-01" })).toThrowError(
      DesktopServiceError
    );

    try {
      service.decommissionDevice(TENANT_B_ACTOR, "kiosk-isolated-01");
      expect.fail("Expected cross-tenant decommission to throw 403");
    } catch (error) {
      expect(error).toBeInstanceOf(DesktopServiceError);
      if (error instanceof DesktopServiceError) {
        expect(error.statusCode).toBe(403);
        expect(error.code).toBe("FORBIDDEN");
      }
    }

    const result = service.decommissionDevice(TENANT_A_ACTOR, "kiosk-isolated-01");
    expect(result.device.status).toBe("decommissioned");
    expect(service.getEvents(TENANT_A_ACTOR).length).toBe(2);
    expect(service.getEvents(TENANT_B_ACTOR).length).toBe(0);
  });
});
