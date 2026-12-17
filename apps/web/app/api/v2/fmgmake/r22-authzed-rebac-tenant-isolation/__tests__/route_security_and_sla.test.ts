import { NextRequest } from "next/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AuthzedRebacTenantIsolationAdapter } from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_adapter";
import {
  F09_AVAILABILITY_SLA_TARGET,
  F09_CLOUDEVENT_TYPE,
  F09_CONTRACT_VERSION,
  F09_ENTITY_NAME,
  F09_FALLBACK_BUDGET_MS,
} from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_schema";
import { AuthzedRebacTenantIsolationService } from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_service";
import {
  resetAuthzedRebacIsolationServiceForTests,
  setAuthzedRebacIsolationServiceForTests,
} from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  checkAuthzedHealth: vi.fn(async () => ({
    status: "healthy",
  })),
}));

const BASE_URL = "https://app.fmgmake.example/api/v2/fmgmake/r22-authzed-rebac-tenant-isolation";

function buildValidPayload(tenantId: string, checkCount = 1) {
  const checks = Array.from({ length: checkCount }, (_, i) => ({
    checkId: `chk_${i + 1}`,
    subjectType: "user",
    subjectId: `usr_${i + 1}`,
    resourceType: "survey",
    resourceId: `srv_${i + 1}`,
    resourceTenantId: tenantId,
    permission: i % 2 === 0 ? "read" : "export",
  }));
  return {
    schemaVersion: F09_CONTRACT_VERSION,
    policyVersion: "own19-v2",
    checks,
  };
}

describe("R22-F09 API route security, streaming (JSON/SSE/NDJSON), rate-limit 429, fallback, and 99.95% SLA", () => {
  afterEach(() => {
    resetAuthzedRebacIsolationServiceForTests();
  });

  test("GET ?mode=health returns OWN-19 metadata, R22-E003 reuse, 99.95% SLA target, and SES-1 cache headers", async () => {
    const res = await GET(new NextRequest(`${BASE_URL}?mode=health`, { method: "GET" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=10");

    const data = await res.json();
    expect(data.featureId).toBe("R22-F09");
    expect(data.contractVersion).toBe("2.0.0");
    expect(data.entityName).toBe(F09_ENTITY_NAME);
    expect(data.cloudEventType).toBe(F09_CLOUDEVENT_TYPE);
    expect(data.own19.reuseEntity).toBe("R22-E003");
    expect(data.availabilitySlaTarget).toBe(F09_AVAILABILITY_SLA_TARGET);
  });

  test("enforces 401 auth, 403 IDOR, 400 Idempotency-Key/JSON/schema, 403 OpenMLS downgrade, 409 conflict, and 429 rate-limit", async () => {
    const adapter = new AuthzedRebacTenantIsolationAdapter({
      bucketCapacity: 2,
      refillTokensPerSec: 1,
      grpcClient: {
        async checkPermission() {
          return true;
        },
      },
    });
    setAuthzedRebacIsolationServiceForTests(new AuthzedRebacTenantIsolationService({ adapter }));

    const badMode = await GET(new NextRequest(`${BASE_URL}?mode=invalid`, { method: "GET" }));
    expect(badMode.status).toBe(400);

    const unauthOutbox = await GET(new NextRequest(`${BASE_URL}?mode=outbox`, { method: "GET" }));
    expect(unauthOutbox.status).toBe(401);

    const noAuth = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "idem_401" },
        body: JSON.stringify(buildValidPayload("tenant_a")),
      })
    );
    expect(noAuth.status).toBe(401);

    const idor = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "x-resource-tenant-id": "tenant_b",
          "idempotency-key": "idem_403",
        },
        body: JSON.stringify(buildValidPayload("tenant_a")),
      })
    );
    expect(idor.status).toBe(403);

    const missingIdem = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": "tenant_a" },
        body: JSON.stringify(buildValidPayload("tenant_a")),
      })
    );
    expect(missingIdem.status).toBe(400);

    const badJson = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_a",
          "idempotency-key": "idem_bad_json",
          "x-correlation-id": "corr_f09_custom",
        },
        body: "{bad",
      })
    );
    expect(badJson.status).toBe(400);

    const badSchema = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_a",
          "idempotency-key": "idem_bad_schema",
        },
        body: JSON.stringify({ ...buildValidPayload("tenant_a"), schemaVersion: "1.0.0" }),
      })
    );
    expect(badSchema.status).toBe(400);

    const mlsDowngrade = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_mls_403",
        },
        body: JSON.stringify({
          ...buildValidPayload("tenant_a"),
          openMls: {
            groupId: "grp_f09",
            epoch: 2,
            ciphersuite: "MLS_WEAK_EXPORT",
            keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
          },
        }),
      })
    );
    expect(mlsDowngrade.status).toBe(403);

    const okFirst = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_conflict_01",
        },
        body: JSON.stringify(buildValidPayload("tenant_a", 2)),
      })
    );
    expect(okFirst.status).toBe(200);
    expect(okFirst.headers.get("content-type")).toContain("text/event-stream");

    const conflict = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/x-ndjson",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_conflict_01",
        },
        body: JSON.stringify({ ...buildValidPayload("tenant_a", 2), policyVersion: "own19-v9" }),
      })
    );
    expect(conflict.status).toBe(409);

    const rateLimited = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_rate_limit_429",
        },
        body: JSON.stringify(buildValidPayload("tenant_a", 2)),
      })
    );
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers.get("retry-after")).toBeTruthy();
  });

  test("supports JSON, SSE, and NDJSON streaming modes plus tenant-isolated GET ?mode=outbox", async () => {
    const adapter = new AuthzedRebacTenantIsolationAdapter({
      grpcClient: {
        async checkPermission() {
          return true;
        },
      },
    });
    setAuthzedRebacIsolationServiceForTests(new AuthzedRebacTenantIsolationService({ adapter }));

    const sseRes = await POST(
      new NextRequest(`${BASE_URL}?stream=sse`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_stream_f09",
          "idempotency-key": "idem_sse_f09",
        },
        body: JSON.stringify(buildValidPayload("tenant_stream_f09", 2)),
      })
    );
    expect(sseRes.status).toBe(200);
    const sseBody = await sseRes.text();
    expect(sseBody).toContain("event: progress");
    expect(sseBody).toContain("event: cloudevent");
    expect(sseBody).toContain("event: completed");

    const ndjsonRes = await POST(
      new NextRequest(`${BASE_URL}?stream=ndjson`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_stream_f09",
          "idempotency-key": "idem_ndjson_f09",
        },
        body: JSON.stringify(buildValidPayload("tenant_stream_f09", 2)),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    const lines = (await ndjsonRes.text()).trim().split("\n");
    expect(lines).toHaveLength(4);

    const outboxRes = await GET(
      new NextRequest(`${BASE_URL}?mode=outbox`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant_stream_f09" },
      })
    );
    expect(outboxRes.status).toBe(200);
    const outboxData = await outboxRes.json();
    expect(outboxData.incidents).toHaveLength(2);
    expect(outboxData.outbox).toHaveLength(0);
  });

  test("meets <500ms [SES-2] fallback drill and >=99.95% availability SLA", async () => {
    const start = performance.now();
    const res = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_fallback_f09",
          "idempotency-key": "idem_fallback_f09",
        },
        body: JSON.stringify(buildValidPayload("tenant_fallback_f09", 20)),
      })
    );
    const elapsedMs = performance.now() - start;
    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(F09_FALLBACK_BUDGET_MS);

    const data = await res.json();
    expect(data.degradedFallback).toBe(true);
    expect(data.stateRecord.status).toBe("DEGRADED_FALLBACK");
    expect(data.metrics.observedAvailability).toBeGreaterThanOrEqual(F09_AVAILABILITY_SLA_TARGET);
  });
});
