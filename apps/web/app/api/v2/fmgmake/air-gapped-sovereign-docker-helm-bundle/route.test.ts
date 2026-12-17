import { describe, expect, test } from "vitest";
import {
  SOVEREIGN_CLOUD_EVENT_TYPE,
  SOVEREIGN_TABLE_NAME,
  SovereignBundleService,
  computeDeterministicDigest,
} from "../../../../../../../deploy/sovereign/index";
import { createSovereignHandlers } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle";
const IMG_DIGEST = computeDeterministicDigest("route-test-api-v1");
const CHART_DIGEST = computeDeterministicDigest("route-test-chart-v1");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object response");
  }
  return parsed;
}

function authHeaders(
  tenantId: string,
  permissions = "sovereign:read,sovereign:write,sovereign:reconcile,sovereign:rollback"
): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": "operator-1",
    "x-permissions": permissions,
  };
}

function makeBundleBody(action: string, releaseVersion = "2026.12.1"): Record<string, unknown> {
  return {
    action,
    releaseVersion,
    clusterId: "sov-cluster-01",
    namespace: "core-airgap",
    internalRegistryHost: "registry.airgap.internal",
    gitCommitSha: "0123456789abcdef0123456789abcdef01234567",
    images: [
      {
        name: "core-api",
        registry: "registry.airgap.internal:5000",
        repository: "fmgmake/core-api",
        tag: "v2026.12.1",
        digest: IMG_DIGEST,
      },
    ],
    helmCharts: [
      {
        chartName: "fmgmake-stack",
        version: "1.0.0",
        chartDigest: CHART_DIGEST,
        repositoryUrl: "oci://registry.airgap.internal:5000/charts",
      },
    ],
    egressEndpoints: ["https://registry.airgap.internal:5000/v2"],
  };
}

describe("/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle route", () => {
  test("returns 401 when ReBAC tenant/actor headers are missing", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);
    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(makeBundleBody("build")),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("builds an air-gapped bundle via POST and lists it via GET", async () => {
    const handlers = createSovereignHandlers(new SovereignBundleService());
    const buildRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-1"),
        body: JSON.stringify(makeBundleBody("build")),
      })
    );
    expect(buildRes.status).toBe(201);
    const buildJson = await readJsonObject(buildRes);
    const release = isRecord(buildJson["release"]) ? buildJson["release"] : {};
    expect(release["tableName"]).toBe(SOVEREIGN_TABLE_NAME);

    const listRes = await handlers.GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-route-1"),
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = await readJsonObject(listRes);
    const releases = Array.isArray(listJson["releases"]) ? listJson["releases"] : [];
    expect(releases).toHaveLength(1);
  });

  test("returns 422 on verify when :latest tag or external egress URL is present", async () => {
    const handlers = createSovereignHandlers(new SovereignBundleService());
    const badBody = makeBundleBody("verify");
    badBody["egressEndpoints"] = ["https://public.external.example.com/telemetry"];
    badBody["images"] = [
      {
        name: "core-api",
        registry: "registry.airgap.internal:5000",
        repository: "fmgmake/core-api",
        tag: "latest",
        digest: IMG_DIGEST,
      },
    ];
    const verifyRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-2"),
        body: JSON.stringify(badBody),
      })
    );
    expect(verifyRes.status).toBe(422);
    const verifyJson = await readJsonObject(verifyRes);
    const violations = Array.isArray(verifyJson["violations"]) ? verifyJson["violations"] : [];
    expect(violations).toHaveLength(2);
  });

  test("reconciles a release, reports SLA summary, and emits CloudEvents", async () => {
    const handlers = createSovereignHandlers(new SovereignBundleService());
    const buildRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-3"),
        body: JSON.stringify(makeBundleBody("build")),
      })
    );
    const buildJson = await readJsonObject(buildRes);
    const releaseObj = isRecord(buildJson["release"]) ? buildJson["release"] : {};
    const releaseId = typeof releaseObj["releaseId"] === "string" ? releaseObj["releaseId"] : "";
    const manifestDigest =
      typeof releaseObj["manifestDigest"] === "string" ? releaseObj["manifestDigest"] : "";

    const recRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-3"),
        body: JSON.stringify({
          action: "reconcile",
          releaseId,
          bootDurationMs: 48_000,
          liveState: {
            clusterId: "sov-cluster-01",
            namespace: "core-airgap",
            activeReleaseVersion: "2026.12.1",
            activeManifestDigest: manifestDigest,
            runningImageDigests: { "core-api": IMG_DIGEST },
            installedChartVersions: { "fmgmake-stack": "1.0.0" },
          },
        }),
      })
    );
    expect(recRes.status).toBe(200);
    const recJson = await readJsonObject(recRes);
    expect(recJson["status"]).toBe("RECONCILED");
    expect(recJson["slaCompliant"]).toBe(true);

    const slaRes = await handlers.GET(
      new Request(`${BASE_URL}?view=sla`, {
        method: "GET",
        headers: authHeaders("tenant-route-3"),
      })
    );
    expect(slaRes.status).toBe(200);
    const slaJson = await readJsonObject(slaRes);
    const sla = isRecord(slaJson["sla"]) ? slaJson["sla"] : {};
    expect(sla["totalBoots"]).toBe(1);
    expect(sla["complianceRatePct"]).toBe(100);

    const eventsRes = await handlers.GET(
      new Request(`${BASE_URL}?view=events`, {
        method: "GET",
        headers: authHeaders("tenant-route-3"),
      })
    );
    expect(eventsRes.status).toBe(200);
    const eventsJson = await readJsonObject(eventsRes);
    const events = Array.isArray(eventsJson["events"]) ? eventsJson["events"] : [];
    expect(events).toHaveLength(2);
    const firstEvent = isRecord(events[0]) ? events[0] : {};
    expect(firstEvent["type"]).toBe(SOVEREIGN_CLOUD_EVENT_TYPE);
  });

  test("falls back to last-known-good rollback plan on reconciliation failure", async () => {
    const handlers = createSovereignHandlers(new SovereignBundleService());
    const buildV1 = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-4"),
        body: JSON.stringify(makeBundleBody("build", "2026.12.1")),
      })
    );
    const v1Json = await readJsonObject(buildV1);
    const v1Rel = isRecord(v1Json["release"]) ? v1Json["release"] : {};
    const v1Id = typeof v1Rel["releaseId"] === "string" ? v1Rel["releaseId"] : "";
    const v1Digest = typeof v1Rel["manifestDigest"] === "string" ? v1Rel["manifestDigest"] : "";

    const liveState = {
      clusterId: "sov-cluster-01",
      namespace: "core-airgap",
      activeReleaseVersion: "2026.12.1",
      activeManifestDigest: v1Digest,
      runningImageDigests: { "core-api": IMG_DIGEST },
      installedChartVersions: { "fmgmake-stack": "1.0.0" },
    };

    await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-4"),
        body: JSON.stringify({
          action: "reconcile",
          releaseId: v1Id,
          bootDurationMs: 30_000,
          liveState,
        }),
      })
    );

    const buildV2 = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-4"),
        body: JSON.stringify(makeBundleBody("build", "2026.12.2")),
      })
    );
    const v2Json = await readJsonObject(buildV2);
    const v2Rel = isRecord(v2Json["release"]) ? v2Json["release"] : {};
    const v2Id = typeof v2Rel["releaseId"] === "string" ? v2Rel["releaseId"] : "";

    const failRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-4"),
        body: JSON.stringify({
          action: "reconcile",
          releaseId: v2Id,
          bootDurationMs: 52_000,
          simulateFailure: true,
          liveState,
        }),
      })
    );
    expect(failRes.status).toBe(200);
    const failJson = await readJsonObject(failRes);
    expect(failJson["status"]).toBe("ROLLED_BACK");
    const rollbackPlan = isRecord(failJson["rollbackPlan"]) ? failJson["rollbackPlan"] : {};
    expect(rollbackPlan["targetReleaseId"]).toBe(v1Id);
  });

  test("enforces cross-tenant isolation and permission checks across route calls", async () => {
    const handlers = createSovereignHandlers(new SovereignBundleService());
    const buildRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-iso-a"),
        body: JSON.stringify(makeBundleBody("build")),
      })
    );
    const buildJson = await readJsonObject(buildRes);
    const rel = isRecord(buildJson["release"]) ? buildJson["release"] : {};
    const releaseId = typeof rel["releaseId"] === "string" ? rel["releaseId"] : "";

    const crossTenantRes = await handlers.GET(
      new Request(`${BASE_URL}?releaseId=${encodeURIComponent(releaseId)}`, {
        method: "GET",
        headers: authHeaders("tenant-iso-b"),
      })
    );
    expect(crossTenantRes.status).toBe(404);

    const forbiddenRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-iso-a", "sovereign:read"),
        body: JSON.stringify(makeBundleBody("build")),
      })
    );
    expect(forbiddenRes.status).toBe(403);
  });
});
