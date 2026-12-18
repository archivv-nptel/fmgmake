import { beforeEach, describe, expect, test } from "vitest";
import {
  R22_F34_CLOUDEVENT_TYPE,
  R22_F34_FEATURE_ID,
  R22_F34_STORAGE_MODEL,
  defaultOfflinePwaSyncService,
} from "../../../../../../../mobile/pwa/index";
import type {
  DispatchAlertResult,
  PwaStateSnapshot,
  RevokePushResult,
  SetDegradedModeResult,
  SyncDeltaResult,
} from "../../../../../../../mobile/pwa/index";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://fmgmake.local/api/v2/fmgmake/offline-first-responsive-pwa-push-alerts";

interface AuthHeaderOverrides {
  readonly actorId?: string;
  readonly tenantId?: string;
  readonly roles?: string;
}

function authHeaders(overrides: AuthHeaderOverrides = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-actor-id": overrides.actorId ?? "actor-01",
    "x-tenant-id": overrides.tenantId ?? "tenant-alpha",
    "x-actor-roles": overrides.roles ?? "operator,admin",
  };
}

async function readJson<T>(response: Response): Promise<T> {
  const raw: unknown = JSON.parse(await response.text());
  return raw as T;
}

describe("R22-F34 HTTP Route (/api/v2/fmgmake/offline-first-responsive-pwa-push-alerts)", () => {
  beforeEach(() => {
    defaultOfflinePwaSyncService.reset();
  });

  test("returns 401 when required SES-1 actor auth headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);
    const getBody = await readJson<{ error: string }>(getRes);
    expect(getBody.error).toBe("UNAUTHORIZED");

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "x-actor-id": "actor-01", "x-tenant-id": "tenant-alpha" },
        body: JSON.stringify({ action: "set_degraded_mode", enabled: true }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across query, body, and device revocation", async () => {
    const crossTenantGet = GET(
      new Request(`${BASE_URL}?tenantId=tenant-beta`, {
        method: "GET",
        headers: authHeaders({ tenantId: "tenant-alpha" }),
      })
    );
    expect(crossTenantGet.status).toBe(403);
    const getErr = await readJson<{ error: string }>(crossTenantGet);
    expect(getErr.error).toBe("TENANT_ISOLATION_VIOLATION");

    const crossTenantPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders({ tenantId: "tenant-alpha" }),
        body: JSON.stringify({
          action: "set_degraded_mode",
          tenantId: "tenant-beta",
          enabled: true,
        }),
      })
    );
    expect(crossTenantPost.status).toBe(403);

    const regRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders({ tenantId: "tenant-alpha" }),
        body: JSON.stringify({
          action: "register_push",
          deviceId: "dev-alpha-only",
          endpoint: "https://push.example.com/sub/alpha-only",
          keys: { p256dh: "p256dh-alpha-only", auth: "auth-alpha" },
        }),
      })
    );
    expect(regRes.status).toBe(201);

    const idorDelete = DELETE(
      new Request(`${BASE_URL}?deviceId=dev-alpha-only`, {
        method: "DELETE",
        headers: authHeaders({ tenantId: "tenant-beta", actorId: "actor-beta" }),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 on invalid JSON, schema validation failures, and missing DELETE deviceId", async () => {
    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: "{not-valid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);
    const badJsonBody = await readJson<{ error: string }>(badJsonRes);
    expect(badJsonBody.error).toBe("INVALID_JSON");

    const badSchemaRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "dispatch_alert",
          title: "",
          body: "Missing valid title",
          priority: "urgent",
        }),
      })
    );
    expect(badSchemaRes.status).toBe(400);
    const badSchemaBody = await readJson<{ error: string; issues: unknown[] }>(badSchemaRes);
    expect(badSchemaBody.error).toBe("VALIDATION_ERROR");
    expect(badSchemaBody.issues.length).toBeGreaterThan(0);

    const missingDeviceDelete = DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders(),
      })
    );
    expect(missingDeviceDelete.status).toBe(400);
  });

  test("handles offline delta sync, push registration, alert dispatch, GET snapshot, and DELETE revocation", async () => {
    const regRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "register_push",
          deviceId: "dev-pwa-01",
          endpoint: "https://push.example.com/sub/pwa-01",
          keys: { p256dh: "p256dh-pwa-01-key", auth: "auth-pwa-01" },
          platform: "desktop_pwa",
          r08EncryptedEnvelopeEnabled: true,
        }),
      })
    );
    expect(regRes.status).toBe(201);

    const syncRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "sync_delta",
          deviceId: "dev-pwa-01",
          clientCursor: 0,
          deltas: [
            {
              mutationId: "mut-route-1",
              entityType: "task",
              entityId: "task-7",
              operation: "upsert",
              clientTimestampMs: 1_700_000_200_000,
              payload: { title: "Inspect valve", completed: false },
            },
          ],
        }),
      })
    );
    expect(syncRes.status).toBe(200);
    const syncBody = await readJson<SyncDeltaResult>(syncRes);
    expect(syncBody.acknowledged).toBe(true);
    expect(syncBody.cursor.serverCursor).toBe(1);
    expect(syncBody.cloudEvent.type).toBe(R22_F34_CLOUDEVENT_TYPE);

    const alertRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "dispatch_alert",
          title: "Valve inspection due",
          body: "Complete checklist before shift end.",
          priority: "high",
          r08EncryptedEnvelope: true,
          evaluatedAtIso: "2026-12-18T14:00:00.000Z",
        }),
      })
    );
    expect(alertRes.status).toBe(202);
    const alertBody = await readJson<DispatchAlertResult>(alertRes);
    expect(alertBody.dispatchedCount).toBe(1);
    expect(alertBody.deliveries[0]?.r08EncryptedEnvelope).toBe(true);

    const getRes = GET(
      new Request(`${BASE_URL}?deviceId=dev-pwa-01`, {
        method: "GET",
        headers: authHeaders(),
      })
    );
    expect(getRes.status).toBe(200);
    const snapshot = await readJson<PwaStateSnapshot>(getRes);
    expect(snapshot.featureId).toBe(R22_F34_FEATURE_ID);
    expect(snapshot.storageModel).toBe(R22_F34_STORAGE_MODEL);
    expect(snapshot.cursors).toHaveLength(1);
    expect(snapshot.subscriptions).toHaveLength(1);
    expect(snapshot.telemetry.totalDispatchedAlerts).toBe(1);

    const delRes = DELETE(
      new Request(`${BASE_URL}?deviceId=dev-pwa-01`, {
        method: "DELETE",
        headers: authHeaders(),
      })
    );
    expect(delRes.status).toBe(200);
    const delBody = await readJson<RevokePushResult>(delRes);
    expect(delBody.revoked).toBe(true);
  });

  test("executes SES-2 degraded fallback drill: buffers push alerts while continuing delta sync acknowledgements", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "register_push",
          deviceId: "dev-fallback-01",
          endpoint: "https://push.example.com/sub/fallback-01",
          keys: { p256dh: "p256dh-fallback-01", auth: "auth-fb-01" },
        }),
      })
    );

    const enableDegradedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "ses2_drill_push_outage",
        }),
      })
    );
    expect(enableDegradedRes.status).toBe(200);
    const degradedBody = await readJson<SetDegradedModeResult>(enableDegradedRes);
    expect(degradedBody.state.enabled).toBe(true);

    const bufferedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "dispatch_alert",
          title: "Outage drill alert",
          body: "Should buffer locally.",
          priority: "critical",
          evaluatedAtIso: "2026-12-18T15:00:00.000Z",
        }),
      })
    );
    expect(bufferedRes.status).toBe(202);
    const bufferedBody = await readJson<DispatchAlertResult>(bufferedRes);
    expect(bufferedBody.degradedModeActive).toBe(true);
    expect(bufferedBody.retryBufferedCount).toBe(1);
    expect(bufferedBody.dispatchedCount).toBe(0);

    const syncDuringDegradedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "sync_delta",
          deviceId: "dev-fallback-01",
          clientCursor: 0,
          deltas: [
            {
              mutationId: "mut-fb-1",
              entityType: "reading",
              entityId: "meter-1",
              operation: "upsert",
              clientTimestampMs: 1_700_000_300_000,
              payload: { kwh: 412.5 },
            },
          ],
        }),
      })
    );
    expect(syncDuringDegradedRes.status).toBe(200);
    const syncDuringDegraded = await readJson<SyncDeltaResult>(syncDuringDegradedRes);
    expect(syncDuringDegraded.acknowledged).toBe(true);
    expect(syncDuringDegraded.degradedModeActive).toBe(true);

    const disableDegradedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: false,
        }),
      })
    );
    expect(disableDegradedRes.status).toBe(200);
    const recoveredBody = await readJson<SetDegradedModeResult>(disableDegradedRes);
    expect(recoveredBody.state.enabled).toBe(false);
    expect(recoveredBody.flushedRetryCount).toBe(1);
    expect(recoveredBody.remainingRetryBufferSize).toBe(0);
  });
});
