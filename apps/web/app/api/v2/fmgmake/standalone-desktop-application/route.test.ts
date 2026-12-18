import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  FEATURE_ID,
  standaloneDesktopService,
} from "../../../../../../../core/standalone-desktop";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/standalone-desktop-application";

function authHeaders(
  tenantId: string,
  actorId = "actor-01",
  roles = "kiosk_admin,field_researcher"
): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected JSON object response");
  }
  return parsed as Record<string, unknown>;
}

describe("API /api/v2/fmgmake/standalone-desktop-application (R22-F39)", () => {
  beforeEach(() => {
    standaloneDesktopService.reset();
  });

  test("returns 401 when SES-1 actor authentication headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);
    const getBody = await readJsonObject(getRes);
    expect(getBody.code).toBe("UNAUTHORIZED");

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "Unauthenticated drill",
        }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR across GET, POST, and DELETE", async () => {
    const enrollRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "enroll_device",
          deviceId: "kiosk-idor-01",
          label: "Alpha Clinical Kiosk",
          platform: "win11",
          appVersion: "2.4.0",
          updateChannel: "stable",
          deploymentRole: "clinical_kiosk",
          coldLaunchMs: 950,
          idleRamMb: 140,
        }),
      })
    );
    expect(enrollRes.status).toBe(201);

    const idorGet = GET(
      new Request(`${BASE_URL}?deviceId=kiosk-idor-01`, {
        method: "GET",
        headers: authHeaders("tenant-beta"),
      })
    );
    expect(idorGet.status).toBe(403);

    const idorSync = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-beta"),
        body: JSON.stringify({
          action: "sync_vault_checkpoint",
          deviceId: "kiosk-idor-01",
          rotateVaultKey: true,
        }),
      })
    );
    expect(idorSync.status).toBe(403);

    const idorDelete = DELETE(
      new Request(`${BASE_URL}?deviceId=kiosk-idor-01`, {
        method: "DELETE",
        headers: authHeaders("tenant-beta"),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 on invalid JSON, unsupported action, or missing DELETE deviceId", async () => {
    const badJson = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: "{not-json",
      })
    );
    expect(badJson.status).toBe(400);

    const badAction = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({ action: "unknown_action" }),
      })
    );
    expect(badAction.status).toBe(400);

    const missingDeviceId = DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(missingDeviceId.status).toBe(400);
  });

  test("enrolls kiosks, evaluates SLA gates, and verifies signed/notarized release manifests", async () => {
    const enrollRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "enroll_device",
          deviceId: "kiosk-sla-01",
          label: "Field Research Laptop",
          platform: "macos14",
          appVersion: "2.4.0",
          updateChannel: "stable",
          deploymentRole: "field_research",
          coldLaunchMs: 1120,
          idleRamMb: 152,
          pendingRecordings: 2,
          queuedAudioSeconds: 95,
        }),
      })
    );
    expect(enrollRes.status).toBe(201);
    const enrollBody = await readJsonObject(enrollRes);
    expect(enrollBody.featureId).toBe(FEATURE_ID);

    const eventObj = enrollBody.event as Record<string, unknown>;
    expect(eventObj.type).toBe(CLOUDEVENT_TYPE);

    const overviewRes = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(overviewRes.status).toBe(200);
    const overviewBody = await readJsonObject(overviewRes);
    const sla = overviewBody.slaTelemetry as Record<string, unknown>;
    expect(sla.compliantDevices).toBe(1);
    expect(sla.nonCompliantDevices).toBe(0);

    const manifests = overviewBody.updateManifests as readonly Record<string, unknown>[];
    const macStable = manifests.find((item) => item.platform === "macos14" && item.channel === "stable");
    expect(macStable).toBeDefined();

    const verifyRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "verify_release",
          platform: "macos14",
          channel: "stable",
          version: macStable?.version,
          signatureDigest: macStable?.signatureDigest,
          notarized: true,
        }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const verifyBody = await readJsonObject(verifyRes);
    const verification = verifyBody.verification as Record<string, unknown>;
    expect(verification.verified).toBe(true);
  });

  test("executes SES-2 degraded fallback drill, local vault checkpoint sync, and device decommission", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "enroll_device",
          deviceId: "kiosk-drill-01",
          label: "Clinic Kiosk Drill Unit",
          platform: "ubuntu24",
          appVersion: "2.4.0",
          updateChannel: "airgapped",
          deploymentRole: "clinical_kiosk",
          coldLaunchMs: 990,
          idleRamMb: 128,
        }),
      })
    );

    const degradedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "SES-2 offline kiosk vault failover drill",
        }),
      })
    );
    expect(degradedRes.status).toBe(200);
    const degradedBody = await readJsonObject(degradedRes);
    expect(degradedBody.affectedDevices).toBe(1);
    const degradedState = degradedBody.degradedMode as Record<string, unknown>;
    expect(degradedState.mode).toBe("strict_offline_kiosk_vault");

    const syncRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "sync_vault_checkpoint",
          deviceId: "kiosk-drill-01",
          rotateVaultKey: true,
          processedRecordingsDelta: 6,
          pendingRecordings: 0,
        }),
      })
    );
    expect(syncRes.status).toBe(200);
    const syncBody = await readJsonObject(syncRes);
    const syncedDevice = syncBody.device as Record<string, unknown>;
    const vault = syncedDevice.sqlCipherVault as Record<string, unknown>;
    expect(vault.rotationEpoch).toBe(2);

    const deleteRes = DELETE(
      new Request(`${BASE_URL}?deviceId=kiosk-drill-01`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleteBody = await readJsonObject(deleteRes);
    expect(deleteBody.decommissioned).toBe(true);
  });
});
