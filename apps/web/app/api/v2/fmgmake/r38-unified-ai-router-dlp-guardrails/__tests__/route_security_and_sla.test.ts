/**
 * R22-F10: API Route Security, Streaming (JSON/SSE/NDJSON), Health, Traces & P99 SLA Tests
 * Part of #7 (R22-F10)
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { checkAuthzedHealth } from "@/lib/authzed";
import { R38ThinAdapter } from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_adapter";
import {
  OPENMLS_ALLOWED_CIPHERSUITES,
  R22_F10_CLOUDEVENT_TYPE,
  R22_F10_ENTITY_NAME,
  R22_F10_SLA_OVERHEAD_P99_MS,
} from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_schema";
import {
  R38UnifiedAiRouterService,
  RouterExecutionResponseSchema,
  resetDefaultR38RouterService,
  setDefaultR38RouterService,
} from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_service";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  checkAuthzedHealth: vi.fn(),
}));

const BASE_URL = "http://localhost:3000/api/v2/fmgmake/r38-unified-ai-router-dlp-guardrails";

const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  featureId: z.string(),
  contractId: z.string(),
  entity: z.string(),
  cloudEventType: z.string(),
  authzed: z.object({
    status: z.enum(["healthy", "disabled", "unhealthy"]),
    enabled: z.boolean(),
  }),
});

const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

const TracesResponseSchema = z.object({
  entity: z.string(),
  tenantId: z.string(),
  count: z.number().int(),
  traces: z.array(
    z.object({
      id: z.string(),
      tenant_id: z.string(),
      idempotency_key: z.string(),
      audit_checksum: z.string().length(64),
    })
  ),
});

const makePostRequest = (body: unknown, headers: Record<string, string> = {}, query = ""): NextRequest =>
  new NextRequest(`${BASE_URL}${query}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const makeGetRequest = (query = "", headers: Record<string, string> = {}): NextRequest =>
  new NextRequest(`${BASE_URL}${query}`, {
    method: "GET",
    headers,
  });

describe("R22-F10 GET route (?mode=health and ?mode=traces)", () => {
  beforeEach(() => {
    resetDefaultR38RouterService();
    vi.mocked(checkAuthzedHealth).mockReset();
  });

  test("returns health status mapping enabled = (status !== 'disabled') across healthy, disabled, and unhealthy", async () => {
    vi.mocked(checkAuthzedHealth).mockResolvedValueOnce({ status: "healthy", latencyMs: 4 });
    const healthyRes = await GET(makeGetRequest("?mode=health"));
    expect(healthyRes.status).toBe(200);
    const healthyJson = HealthResponseSchema.parse(await healthyRes.json());
    expect(healthyJson.status).toBe("ok");
    expect(healthyJson.authzed).toEqual({ status: "healthy", enabled: true });
    expect(healthyJson.entity).toBe(R22_F10_ENTITY_NAME);
    expect(healthyJson.cloudEventType).toBe(R22_F10_CLOUDEVENT_TYPE);

    vi.mocked(checkAuthzedHealth).mockResolvedValueOnce({ status: "disabled" });
    const disabledRes = await GET(makeGetRequest());
    expect(disabledRes.status).toBe(200);
    const disabledJson = HealthResponseSchema.parse(await disabledRes.json());
    expect(disabledJson.status).toBe("ok");
    expect(disabledJson.authzed).toEqual({ status: "disabled", enabled: false });

    vi.mocked(checkAuthzedHealth).mockResolvedValueOnce({
      status: "unhealthy",
      code: "authzed_unavailable",
      latencyMs: 120,
      retryable: true,
    });
    const unhealthyRes = await GET(makeGetRequest("?mode=health"));
    expect(unhealthyRes.status).toBe(200);
    const unhealthyJson = HealthResponseSchema.parse(await unhealthyRes.json());
    expect(unhealthyJson.status).toBe("degraded");
    expect(unhealthyJson.authzed).toEqual({ status: "unhealthy", enabled: true });
  });

  test("enforces tenant isolation on GET ?mode=traces and rejects invalid modes with 400", async () => {
    const missingTenantRes = await GET(makeGetRequest("?mode=traces"));
    expect(missingTenantRes.status).toBe(401);

    await POST(
      makePostRequest(
        { prompt: "Tenant A query" },
        { "x-tenant-id": "tenant-a", "idempotency-key": "trace-k1" }
      )
    );
    await POST(
      makePostRequest(
        { prompt: "Tenant B query" },
        { "x-tenant-id": "tenant-b", "idempotency-key": "trace-k2" }
      )
    );

    const idorRes = await GET(
      makeGetRequest("?mode=traces&tenantId=tenant-b", { "x-tenant-id": "tenant-a" })
    );
    expect(idorRes.status).toBe(403);

    const okRes = await GET(makeGetRequest("?mode=traces&limit=10", { "x-tenant-id": "tenant-a" }));
    expect(okRes.status).toBe(200);
    const tracesBody = TracesResponseSchema.parse(await okRes.json());
    expect(tracesBody.tenantId).toBe("tenant-a");
    expect(tracesBody.traces).toHaveLength(1);
    expect(tracesBody.traces[0]?.idempotency_key).toBe("trace-k1");

    const invalidModeRes = await GET(makeGetRequest("?mode=metrics"));
    expect(invalidModeRes.status).toBe(400);
    const errBody = ErrorResponseSchema.parse(await invalidModeRes.json());
    expect(errBody.error.code).toBe("INVALID_MODE");
  });
});

describe("R22-F10 POST route security, streaming (JSON/SSE/NDJSON) & error handling", () => {
  beforeEach(() => {
    resetDefaultR38RouterService();
  });

  test("handles JSON routing, DLP redaction, idempotency replay, and 409 conflict", async () => {
    const res1 = await POST(
      makePostRequest(
        { prompt: "Email jane@acme.io about renewal", dlpMode: "redact", routingProfile: "balanced" },
        {
          "x-tenant-id": "tenant-1",
          "idempotency-key": "req-100",
          "x-openmls-ciphersuite": OPENMLS_ALLOWED_CIPHERSUITES[0],
        }
      )
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("X-Idempotent-Replay")).toBe("false");
    const data1 = RouterExecutionResponseSchema.parse(await res1.json());
    expect(data1.sanitizedPrompt).toBe("Email [REDACTED_EMAIL] about renewal");
    expect(data1.dlpReport.redactedCount).toBe(1);
    expect(data1.selectedModel.modelId).toBe("r38-balanced-pro-v1");

    const res2 = await POST(
      makePostRequest(
        { prompt: "Email jane@acme.io about renewal", dlpMode: "redact", routingProfile: "balanced" },
        {
          "x-tenant-id": "tenant-1",
          "idempotency-key": "req-100",
          "x-openmls-ciphersuite": OPENMLS_ALLOWED_CIPHERSUITES[0],
        }
      )
    );
    expect(res2.status).toBe(200);
    expect(res2.headers.get("X-Idempotent-Replay")).toBe("true");
    const data2 = RouterExecutionResponseSchema.parse(await res2.json());
    expect(data2.idempotentReplay).toBe(true);
    expect(data2.trace.id).toBe(data1.trace.id);

    const conflictRes = await POST(
      makePostRequest(
        { prompt: "Mutated payload", dlpMode: "redact", routingProfile: "lowest_cost" },
        { "x-tenant-id": "tenant-1", "idempotency-key": "req-100" }
      )
    );
    expect(conflictRes.status).toBe(409);
    expect(ErrorResponseSchema.parse(await conflictRes.json()).error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  test("enforces 422 DLP block, 401 missing tenant, 403 IDOR, 403 OpenMLS downgrade, 403 ReBAC deny, 400 invalid JSON/schema, and 500 fallback", async () => {
    const dlpBlockRes = await POST(
      makePostRequest({ prompt: "SSN 123-45-6789", dlpMode: "block" }, { "x-tenant-id": "tenant-1" })
    );
    expect(dlpBlockRes.status).toBe(422);
    expect(ErrorResponseSchema.parse(await dlpBlockRes.json()).error.code).toBe("DLP_VIOLATION_BLOCKED");

    const noTenantRes = await POST(makePostRequest({ prompt: "Hi" }));
    expect(noTenantRes.status).toBe(401);

    const idorRes = await POST(
      makePostRequest({ tenantId: "tenant-other", prompt: "Hi" }, { "x-tenant-id": "tenant-1" })
    );
    expect(idorRes.status).toBe(403);

    const downgradeRes = await POST(
      makePostRequest(
        { prompt: "Hi" },
        { "x-tenant-id": "tenant-1", "x-openmls-ciphersuite": "TLS_NULL_WITH_NULL_NULL" }
      )
    );
    expect(downgradeRes.status).toBe(403);
    expect(ErrorResponseSchema.parse(await downgradeRes.json()).error.code).toBe(
      "OPENMLS_CIPHERSUITE_REJECTED"
    );

    const badJsonRes = await POST(makePostRequest("{not valid json", { "x-tenant-id": "tenant-1" }));
    expect(badJsonRes.status).toBe(400);
    expect(ErrorResponseSchema.parse(await badJsonRes.json()).error.code).toBe("INVALID_JSON");

    const badSchemaRes = await POST(makePostRequest({}, { "x-tenant-id": "tenant-1" }));
    expect(badSchemaRes.status).toBe(400);
    expect(ErrorResponseSchema.parse(await badSchemaRes.json()).error.code).toBe("INVALID_REQUEST");

    setDefaultR38RouterService(
      new R38UnifiedAiRouterService({
        adapter: new R38ThinAdapter({
          rebacAuthorizer: { checkPermission: async () => "deny" },
        }),
      })
    );
    const rebacRes = await POST(makePostRequest({ prompt: "Hi" }, { "x-tenant-id": "tenant-1" }));
    expect(rebacRes.status).toBe(403);
    expect(ErrorResponseSchema.parse(await rebacRes.json()).error.code).toBe("REBAC_PERMISSION_DENIED");

    const brokenService = new R38UnifiedAiRouterService();
    vi.spyOn(brokenService, "executeRouting").mockRejectedValueOnce(new Error("boom"));
    setDefaultR38RouterService(brokenService);
    const internalRes = await POST(makePostRequest({ prompt: "Hi" }, { "x-tenant-id": "tenant-1" }));
    expect(internalRes.status).toBe(500);
    expect(ErrorResponseSchema.parse(await internalRes.json()).error.code).toBe("INTERNAL_ROUTER_ERROR");
  });

  test("streams SSE via Accept header and NDJSON via query/body streamMode", async () => {
    const sseRes = await POST(
      makePostRequest(
        { prompt: "Stream via SSE", routingProfile: "highest_quality" },
        { "x-tenant-id": "tenant-stream", accept: "text/event-stream" }
      )
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("Content-Type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: routing_decision");
    expect(sseText).toContain("event: dlp_report");
    expect(sseText).toContain("event: cloudevent");
    expect(sseText).toContain("event: trace");
    expect(sseText).toContain("event: done");

    const ndjsonRes = await POST(
      makePostRequest(
        { prompt: "Stream via NDJSON", streamMode: "ndjson" },
        { "x-tenant-id": "tenant-stream" }
      )
    );
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("Content-Type")).toContain("application/x-ndjson");
    const ndjsonLines = (await ndjsonRes.text()).trim().split("\n");
    expect(ndjsonLines).toHaveLength(4);
    const parsedTypes = ndjsonLines.map(
      (line) => z.object({ type: z.string() }).parse(JSON.parse(line)).type
    );
    expect(parsedTypes).toEqual(["routing_decision", "dlp_report", "cloudevent", "trace"]);

    const queryNdjsonRes = await POST(
      makePostRequest(
        { prompt: "Stream via query param" },
        { "x-tenant-id": "tenant-stream" },
        "?stream=ndjson"
      )
    );
    expect(queryNdjsonRes.headers.get("Content-Type")).toContain("application/x-ndjson");

    const acceptNdjsonRes = await POST(
      makePostRequest(
        { prompt: "Stream via accept header" },
        { "x-tenant-id": "tenant-stream", accept: "application/x-ndjson" }
      )
    );
    expect(acceptNdjsonRes.headers.get("Content-Type")).toContain("application/x-ndjson");
  });

  test("meets SLA: router overhead P99 < 10ms across 100 consecutive requests", async () => {
    const overheads: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const res = await POST(
        makePostRequest(
          {
            prompt: `Analyze customer feedback batch #${String(i)} from user${String(i)}@example.com`,
            routingProfile: i % 2 === 0 ? "balanced" : "lowest_cost",
            dlpMode: "redact",
          },
          { "x-tenant-id": "tenant-sla", "idempotency-key": `sla-${String(i)}` }
        )
      );
      expect(res.status).toBe(200);
      const parsed = RouterExecutionResponseSchema.parse(await res.json());
      overheads.push(parsed.routerOverheadMs);
    }

    const sorted = overheads.toSorted((a, b) => a - b);
    const p99Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99));
    const p99Ms = sorted[p99Index] ?? 0;
    expect(p99Ms).toBeLessThan(R22_F10_SLA_OVERHEAD_P99_MS);
  });
});
