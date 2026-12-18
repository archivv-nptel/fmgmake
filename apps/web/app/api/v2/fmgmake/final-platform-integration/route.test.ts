import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  FEATURE_ID,
  defaultPlatformAdapter,
} from "../../../../../../../core/platform-integration";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://fmgmake.meridian.test/api/v2/fmgmake/final-platform-integration";

function authHeaders(
  tenantId = "tenant-alpha",
  actorId = "actor-alice",
  roles = "platform:admin,rebac:operator"
): Record<string, string> {
  return {
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
    "content-type": "application/json",
  };
}

describe("API /api/v2/fmgmake/final-platform-integration (R22-F40)", () => {
  beforeEach(() => {
    defaultPlatformAdapter.resetAll();
  });

  test("returns 401 when ReBAC auth headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "test",
        }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const getRes = GET(
      new Request(`${BASE_URL}?tenantId=tenant-other`, {
        method: "GET",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(getRes.status).toBe(403);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          tenantId: "tenant-other",
          enabled: true,
          reason: "cross-tenant probe",
        }),
      })
    );
    expect(postRes.status).toBe(403);

    const deleteRes = DELETE(
      new Request(`${BASE_URL}?peerRepo=R12&tenantId=tenant-other`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(deleteRes.status).toBe(403);
  });

  test("returns 400 on invalid JSON or invalid Zod payloads", async () => {
    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: "{not-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const invalidActionRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "unknown_action",
        }),
      })
    );
    expect(invalidActionRes.status).toBe(400);

    const invalidDeleteRes = DELETE(
      new Request(`${BASE_URL}?peerRepo=R99`, {
        method: "DELETE",
        headers: authHeaders(),
      })
    );
    expect(invalidDeleteRes.status).toBe(400);
  });

  test("executes OIDC bootstrap, CloudEvent routing, chaos drill, and peer unbinding end-to-end", async () => {
    const bootstrapRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "bootstrap_adapter",
          oidcToken: "meridian.oidc.tenant-alpha.actor-alice.platform:admin",
          peerRepos: ["R12", "R22", "R29"],
          planTier: "meridian_growth_149",
          l1UsedCredits: 4_000,
          billingCycle: "2026-12",
        }),
      })
    );
    expect(bootstrapRes.status).toBe(200);
    const bootstrapJson = (await bootstrapRes.json()) as {
      result: { featureId: string; bindings: unknown[]; rolloverEntry: { l2RolledOverCredits: number } };
    };
    expect(bootstrapJson.result.featureId).toBe(FEATURE_ID);
    expect(bootstrapJson.result.bindings).toHaveLength(3);
    expect(bootstrapJson.result.rolloverEntry.l2RolledOverCredits).toBe(2_500);

    const routeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "route_cloudevent",
          eventId: "evt-http-001",
          type: CLOUDEVENT_TYPE,
          subject: "revenue/sync",
          targetPeer: "R12",
          hopOverheadMs: 11,
          data: { ok: true },
        }),
      })
    );
    expect(routeRes.status).toBe(200);
    const routeJson = (await routeRes.json()) as {
      result: { deliveryStatus: string; withinSla: boolean };
    };
    expect(routeJson.result.deliveryStatus).toBe("routed_p1_bus");
    expect(routeJson.result.withinSla).toBe(true);

    const chaosRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "run_chaos_drill",
          targetPeer: "R29",
          faultType: "peer_unreachable",
        }),
      })
    );
    expect(chaosRes.status).toBe(200);
    const chaosJson = (await chaosRes.json()) as {
      result: { circuitTripped: boolean; resultingCircuitState: string };
    };
    expect(chaosJson.result.circuitTripped).toBe(true);
    expect(chaosJson.result.resultingCircuitState).toBe("open");

    const getRes = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(getRes.status).toBe(200);
    const snapshot = (await getRes.json()) as {
      peerHealthSummary: { totalBound: number; circuitOpenCount: number };
      hopOverheadSla: { totalEvents: number; withinSlaCount: number };
    };
    expect(snapshot.peerHealthSummary.totalBound).toBe(3);
    expect(snapshot.peerHealthSummary.circuitOpenCount).toBe(1);
    expect(snapshot.hopOverheadSla.totalEvents).toBe(1);
    expect(snapshot.hopOverheadSla.withinSlaCount).toBe(1);

    const deleteRes = DELETE(
      new Request(`${BASE_URL}?peerRepo=R29`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleteJson = (await deleteRes.json()) as {
      unboundPeer: string;
      remainingBoundPeers: string[];
    };
    expect(deleteJson.unboundPeer).toBe("R29");
    expect(deleteJson.remainingBoundPeers).toEqual(["R12", "R22"]);
  });

  test("handles [SES-2] degraded fallback drill cleanly when P1 bus is unavailable", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "bootstrap_adapter",
          oidcToken: "meridian.oidc.tenant-alpha.actor-alice",
          peerRepos: ["R21", "R22"],
        }),
      })
    );

    const drillRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "run_chaos_drill",
          targetPeer: "R21",
          faultType: "p1_bus_unavailable",
        }),
      })
    );
    expect(drillRes.status).toBe(200);
    const drillJson = (await drillRes.json()) as {
      result: { isolatedInStandaloneL1: boolean };
    };
    expect(drillJson.result.isolatedInStandaloneL1).toBe(true);

    const bufferedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "route_cloudevent",
          eventId: "evt-degraded-01",
          type: CLOUDEVENT_TYPE,
          subject: "l1/fallback",
          targetPeer: "R22",
          hopOverheadMs: 5,
          data: { fallback: true },
        }),
      })
    );
    expect(bufferedRes.status).toBe(200);
    const bufferedJson = (await bufferedRes.json()) as {
      result: { deliveryStatus: string };
    };
    expect(bufferedJson.result.deliveryStatus).toBe("buffered_l1_degraded");

    const recoverRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: false,
          reason: "P1 bus restored",
        }),
      })
    );
    expect(recoverRes.status).toBe(200);
    const recoverJson = (await recoverRes.json()) as {
      result: { mode: string; peerHealthSummary: { circuitOpenCount: number } };
    };
    expect(recoverJson.result.mode).toBe("p1_connected");
    expect(recoverJson.result.peerHealthSummary.circuitOpenCount).toBe(0);
  });
});
