import { beforeEach, describe, expect, test } from "vitest";
import {
  R22_F15_CLOUDEVENT_TYPE,
  R22_F15_STORAGE_MODEL,
  isRecord,
} from "../../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_schema";
import { type CiSuiteRuntimeContainer, resetCiSuiteServiceForTesting } from "../handlers";
import * as routeModule from "../route";

const ROUTE_URL = "http://localhost/api/v2/fmgmake/automated-contract-load-regression-ci-suite";

function buildPostPayload(tenantId: string): Record<string, unknown> {
  return {
    tenantId,
    pipelineRunId: "run-sec-01",
    commitSha: "deadbeef01",
    branch: "main",
    fixtures: [
      {
        name: "pg-ci",
        image: "postgres:16-alpine",
        isolatedNetwork: true,
        seedProfile: "default",
        readinessTimeoutMs: 12_000,
      },
    ],
    baselineContract: {
      format: "openapi",
      version: "1.0.0",
      endpoints: [
        {
          method: "GET",
          path: "/api/v2/status",
          requestFields: [],
          responseFields: [{ name: "healthy", type: "boolean", required: true }],
        },
      ],
    },
    candidateContract: {
      format: "openapi",
      version: "1.0.1",
      endpoints: [
        {
          method: "GET",
          path: "/api/v2/status",
          requestFields: [],
          responseFields: [{ name: "healthy", type: "boolean", required: true }],
        },
      ],
    },
    idorTargets: [
      {
        resourceType: "pipeline_snapshot",
        endpoint: "/api/v2/fmgmake/automated-contract-load-regression-ci-suite",
        ownerTenantId: tenantId,
        resourceId: "snap-sec-1",
      },
    ],
    fuzzSeed: 99,
    fuzzIterations: 3,
    loadMetrics: {
      totalPipelineDurationMs: 120_000,
      p95LatencyMs: 110,
      errorRatePercent: 0,
      virtualUsers: 30,
      throughputRps: 250,
    },
  };
}

describe("R22-F15 route security, [SES-1] ReBAC IDOR enforcement, and HTTP round-trip", () => {
  let container: CiSuiteRuntimeContainer;

  beforeEach(() => {
    container = resetCiSuiteServiceForTesting();
  });

  test("route module exports strictly GET and POST", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("rejects unauthenticated GET and POST requests with 401", async () => {
    const getRes = await routeModule.GET(new Request(ROUTE_URL));
    expect(getRes.status).toBe(401);

    const postRes = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildPostPayload("tenant-a")),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("[SES-1] enforces strict 403 IDOR denial on cross-tenant POST and GET requests", async () => {
    const crossTenantPost = new Request(ROUTE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-id": "user-a",
        "x-tenant-id": "tenant-a",
        "x-actor-permissions": "ci_suite:admin",
      },
      body: JSON.stringify(buildPostPayload("tenant-b")),
    });

    const postRes = await routeModule.POST(crossTenantPost);
    expect(postRes.status).toBe(403);
    const postBody: unknown = await postRes.json();
    expect(isRecord(postBody) ? postBody.error : undefined).toBe("FORBIDDEN_IDOR");
    expect(container.eventPublisher.getEvents()).toHaveLength(0);

    const crossTenantGet = new Request(`${ROUTE_URL}?tenantId=tenant-b`, {
      method: "GET",
      headers: {
        "x-actor-id": "user-a",
        "x-tenant-id": "tenant-a",
        "x-actor-permissions": "ci_suite:read,ci_suite:admin",
      },
    });

    const getRes = await routeModule.GET(crossTenantGet);
    expect(getRes.status).toBe(403);
    const getBody: unknown = await getRes.json();
    expect(isRecord(getBody) ? getBody.error : undefined).toBe("FORBIDDEN_IDOR");
  });

  test("[SES-1] denies POST with 403 when actor lacks ci_suite:execute permission", async () => {
    const readOnlyPost = new Request(ROUTE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-actor-id": "viewer-a",
        "x-tenant-id": "tenant-a",
        "x-actor-permissions": "ci_suite:read",
      },
      body: JSON.stringify(buildPostPayload("tenant-a")),
    });

    const res = await routeModule.POST(readOnlyPost);
    expect(res.status).toBe(403);
  });

  test("executes suite via POST, persists in fmgmake_ci_quality_snapshots_f15, and retrieves via GET", async () => {
    const postRes = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "runner-a",
          "x-tenant-id": "tenant-a",
          "x-actor-permissions": "ci_suite:execute,ci_suite:read",
        },
        body: JSON.stringify(buildPostPayload("tenant-a")),
      })
    );

    expect(postRes.status).toBe(201);
    const postBody: unknown = await postRes.json();
    expect(isRecord(postBody)).toBe(true);
    if (!isRecord(postBody)) {
      return;
    }

    expect(postBody.storageModel).toBe(R22_F15_STORAGE_MODEL);
    const snapshot = postBody.snapshot;
    const cloudEvent = postBody.cloudEvent;
    expect(isRecord(snapshot)).toBe(true);
    expect(isRecord(cloudEvent)).toBe(true);
    if (!isRecord(snapshot) || !isRecord(cloudEvent)) {
      return;
    }

    expect(snapshot.status).toBe("passed");
    expect(cloudEvent.type).toBe(R22_F15_CLOUDEVENT_TYPE);

    const snapshotId = typeof snapshot.snapshotId === "string" ? snapshot.snapshotId : "";

    const getByIdRes = await routeModule.GET(
      new Request(`${ROUTE_URL}?tenantId=tenant-a&snapshotId=${encodeURIComponent(snapshotId)}`, {
        headers: {
          "x-actor-id": "runner-a",
          "x-tenant-id": "tenant-a",
          "x-actor-permissions": "ci_suite:read",
        },
      })
    );
    expect(getByIdRes.status).toBe(200);

    const listRes = await routeModule.GET(
      new Request(`${ROUTE_URL}?tenantId=tenant-a&limit=10`, {
        headers: {
          "x-actor-id": "runner-a",
          "x-tenant-id": "tenant-a",
          "x-actor-permissions": "ci_suite:read",
        },
      })
    );
    expect(listRes.status).toBe(200);
    const listBody: unknown = await listRes.json();
    if (isRecord(listBody) && Array.isArray(listBody.snapshots)) {
      expect(listBody.snapshots).toHaveLength(1);
    }
  });

  test("returns 200 degraded fallback payload over HTTP when CI runner backend is unavailable", async () => {
    container.runner.setUnavailable(true, "CI cluster maintenance window");

    const postRes = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "runner-a",
          "x-tenant-id": "tenant-a",
          "x-actor-permissions": "ci_suite:execute",
        },
        body: JSON.stringify(buildPostPayload("tenant-a")),
      })
    );

    expect(postRes.status).toBe(200);
    const body: unknown = await postRes.json();
    if (isRecord(body) && isRecord(body.snapshot)) {
      expect(body.snapshot.degraded).toBe(true);
      expect(body.snapshot.fallbackUsed).toBe(true);
      expect(body.snapshot.status).toBe("degraded_fallback");
    }
  });
});
