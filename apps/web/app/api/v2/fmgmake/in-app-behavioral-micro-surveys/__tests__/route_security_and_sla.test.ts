import { NextRequest } from "next/server";
import { performance } from "node:perf_hooks";
import { describe, expect, test, vi } from "vitest";
import {
  InAppMicroSurveyAdapter,
  Own19ProviderUnavailableError,
} from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_adapter";
import {
  F02_CLOUDEVENT_TYPE,
  F02_FEATURE_ID,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  sha256Hex,
} from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_schema";
import { createF02RouteHandlers } from "../handlers";

vi.unmock("crypto");
vi.unmock("node:crypto");

vi.mock("@/lib/authzed", () => ({
  isAuthzedEnabled: () => false,
  getAuthzedClient: () => null,
  checkAuthzedHealth: async () => ({ status: "disabled" as const }),
}));

const ROUTE_URL = "http://localhost:3000/api/v2/fmgmake/in-app-behavioral-micro-surveys";

function makeAuthHeaders(tenantId: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer tenant:${tenantId}`,
    "x-tenant-id": tenantId,
    ...extra,
  };
}

function makeEvaluateBody(tenantId: string, eventCount = 5) {
  return {
    schemaVersion: "v1",
    tenant_id: tenantId,
    payload: {
      operation: "evaluate_triggers",
      events: Array.from({ length: eventCount }, (_, idx) => ({
        eventId: `ev_${idx}`,
        userId: `usr_${idx}`,
        eventName: "page_checkout",
        timestamp: "2026-12-16T02:00:00.000Z",
        attributes: { plan: "pro" },
      })),
      rules: [
        {
          surveyId: "srv_micro_01",
          triggerEvent: "page_checkout",
          cooldownSeconds: 3600,
          samplingRate: 1,
          priority: 100,
          segmentFilter: { plan: "pro" },
        },
      ],
    },
  };
}

describe("R22-F02 Route Handlers, SSE/NDJSON Bidi-Stream, Security IDOR Fuzzing & SLA/5x Burst", () => {
  test("handles POST JSON, idempotent replay, 409 conflict, GET state, zero-PII GET ?health=true, and OPTIONS", async () => {
    const adapter = new InAppMicroSurveyAdapter({ standaloneLocalOnly: true });
    const handlers = createF02RouteHandlers({ adapter });

    const r1 = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-f02-1" }),
        body: JSON.stringify(makeEvaluateBody("tenant_alpha", 3)),
      })
    );
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as {
      ok: boolean;
      state: { id: string; audit_checksum: string };
      event: { type: string };
    };
    expect(j1.ok).toBe(true);
    expect(j1.event.type).toBe(F02_CLOUDEVENT_TYPE);

    // Replay returns identical checksum
    const rReplay = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-f02-1" }),
        body: JSON.stringify(makeEvaluateBody("tenant_alpha", 3)),
      })
    );
    expect(rReplay.status).toBe(200);
    expect(rReplay.headers.get("x-idempotency-replayed")).toBe("true");
    const jReplay = (await rReplay.json()) as { state: { audit_checksum: string } };
    expect(jReplay.state.audit_checksum).toBe(j1.state.audit_checksum);

    // Conflict returns 409
    const rConflict = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-f02-1" }),
        body: JSON.stringify(makeEvaluateBody("tenant_alpha", 4)),
      })
    );
    expect(rConflict.status).toBe(409);

    // GET state by id
    const rGet = await handlers.GET(
      new NextRequest(`${ROUTE_URL}?id=${encodeURIComponent(j1.state.id)}`, {
        method: "GET",
        headers: makeAuthHeaders("tenant_alpha"),
      })
    );
    expect(rGet.status).toBe(200);

    // Cross-tenant GET state -> 403 IDOR rejection
    const rIdor = await handlers.GET(
      new NextRequest(`${ROUTE_URL}?id=${encodeURIComponent(j1.state.id)}`, {
        method: "GET",
        headers: makeAuthHeaders("tenant_beta"),
      })
    );
    expect(rIdor.status).toBe(403);

    // GET ?health=true returns strictly zero-PII F02HealthResponse (NO observability/spans leak)
    const rHealth = await handlers.GET(new NextRequest(`${ROUTE_URL}?health=true`, { method: "GET" }));
    expect(rHealth.status).toBe(200);
    const jHealth = (await rHealth.json()) as Record<string, unknown>;
    expect(jHealth.status).toBe("healthy");
    expect(jHealth.featureId).toBe(F02_FEATURE_ID);
    expect(jHealth.contract).toBe(OWN19_CONTRACT_ID);
    expect(jHealth.owner).toBe(OWN19_OWNER);
    expect(jHealth.milestone).toBe(OWN19_FROZEN_MILESTONE);
    expect("observability" in jHealth).toBe(false);
    expect("spans" in jHealth).toBe(false);

    // OPTIONS -> 204
    const rOpt = await handlers.OPTIONS();
    expect(rOpt.status).toBe(204);
  });

  test("streams SSE (text/event-stream) and NDJSON bidi-stream (application/x-ndjson) with progress & CloudEvent", async () => {
    const handlers = createF02RouteHandlers({
      adapter: new InAppMicroSurveyAdapter({ standaloneLocalOnly: true }),
    });

    const chunkPayload = "micro-survey-stream-frame-payload";
    const streamBody = {
      schemaVersion: "v1",
      tenant_id: "tenant_stream",
      payload: {
        operation: "transform_stream_batch",
        batchId: "batch_stream_01",
        chunks: [
          { sequence: 0, encoding: "utf8", payload: chunkPayload, expectedSha256: sha256Hex(chunkPayload) },
          { sequence: 1, encoding: "utf8", payload: chunkPayload, expectedSha256: sha256Hex(chunkPayload) },
        ],
        highWaterMark: 2,
        workerConcurrency: 2,
        sliceSizeBytes: 64,
      },
    };

    // SSE mode
    const sseRes = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_stream", {
          accept: "text/event-stream",
          "idempotency-key": "idem-sse-1",
        }),
        body: JSON.stringify(streamBody),
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: ack");
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain(F02_CLOUDEVENT_TYPE);
    expect(sseText).toContain("event: done");

    // NDJSON bidi-stream mode
    const ndjsonRes = await handlers.POST(
      new NextRequest(`${ROUTE_URL}?mode=bidi`, {
        method: "POST",
        headers: makeAuthHeaders("tenant_stream", {
          accept: "application/x-ndjson",
          "idempotency-key": "idem-ndjson-1",
        }),
        body: JSON.stringify(streamBody),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
    const ndjsonLines = (await ndjsonRes.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { event: string });
    const eventNames = ndjsonLines.map((f) => f.event);
    expect(eventNames).toContain("ack");
    expect(eventNames).toContain("progress");
    expect(eventNames).toContain("cloudevent");
    expect(eventNames).toContain("done");
  });

  test("fuzzes 25 adversarial tenant IDs & auth payloads without leaking data or returning 500, and fails closed with 503", async () => {
    const handlers = createF02RouteHandlers({
      adapter: new InAppMicroSurveyAdapter({ standaloneLocalOnly: true }),
    });

    const adversarialTenants = [
      "../admin",
      "tenant_a\u0000tenant_b",
      "tenant_a; DROP TABLE fmgmake_core_f02_state_f02;--",
      "<script>alert(1)</script>",
      "tenant_a/../../etc/passwd",
      "",
      " ",
      "a".repeat(200),
      "tenant_other_01",
      "tenant_other_02",
      "tenant_other_03",
      "tenant_other_04",
      "tenant_other_05",
      "tenant_other_06",
      "tenant_other_07",
      "tenant_other_08",
      "tenant_other_09",
      "tenant_other_10",
      "tenant_other_11",
      "tenant_other_12",
      "tenant_other_13",
      "tenant_other_14",
      "tenant_other_15",
      "tenant_other_16",
      "tenant_other_17",
    ];

    for (let i = 0; i < adversarialTenants.length; i += 1) {
      const targetTenant = adversarialTenants[i] ?? "invalid";
      const res = await handlers.POST(
        new NextRequest(ROUTE_URL, {
          method: "POST",
          headers: makeAuthHeaders("tenant_legit", { "idempotency-key": `idem-fuzz-${i}` }),
          body: JSON.stringify(makeEvaluateBody(targetTenant, 1)),
        })
      );
      expect(res.status).not.toBe(500);
      expect([400, 403]).toContain(res.status);
    }

    // Fail-closed 503 check on write
    const failHandlers = createF02RouteHandlers({
      adapter: new InAppMicroSurveyAdapter({
        standaloneLocalOnly: false,
        baseBackoffMs: 0,
        sleep: async () => undefined,
        poolClient: {
          persistMicroResponse: async () => {
            throw new Own19ProviderUnavailableError({ correlationId: "corr-503" });
          },
        },
      }),
    });
    const res503 = await failHandlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_legit", { "idempotency-key": "idem-fail-503" }),
        body: JSON.stringify({
          schemaVersion: "v1",
          tenant_id: "tenant_legit",
          payload: {
            operation: "submit_micro_response",
            surveyId: "srv_1",
            userId: "usr_1",
            answers: { score: 5 },
          },
        }),
      })
    );
    expect(res503.status).toBe(503);
    const j503 = (await res503.json()) as { code: string };
    expect(j503.code).toBe(OWN19_PROVIDER_UNAVAILABLE_CODE);
  });

  test("meets Feature 02 SLAs: P95 batch turnaround < 650ms, >= 99.5% cache-hit determinism, and zero OOM under 5x burst", async () => {
    const adapter = new InAppMicroSurveyAdapter({ standaloneLocalOnly: true });
    const handlers = createF02RouteHandlers({ adapter });

    // 1. P95 batch turnaround < 650ms across 40 batches (50 events each) + 5x burst (200 concurrent-batched requests)
    const latencies: number[] = [];
    const batchPayload = makeEvaluateBody("tenant_sla", 50);

    // Baseline 1x + 5x burst (250 total requests in waves of 25)
    for (let wave = 0; wave < 10; wave += 1) {
      await Promise.all(
        Array.from({ length: 25 }, async (_, idx) => {
          const opIndex = wave * 25 + idx;
          const t0 = performance.now();
          const res = await handlers.POST(
            new NextRequest(ROUTE_URL, {
              method: "POST",
              headers: makeAuthHeaders("tenant_sla", { "idempotency-key": `idem-burst-${opIndex}` }),
              body: JSON.stringify(batchPayload),
            })
          );
          expect(res.status).toBe(200);
          latencies.push(performance.now() - t0);
        })
      );
    }

    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    const rssMb = process.memoryUsage().rss / (1024 * 1024);

    expect(p95).toBeLessThan(650);
    expect(adapter.getCacheStats().hitRate).toBeGreaterThanOrEqual(0.995);
    expect(rssMb).toBeLessThan(1228.8);
  });

  test("covers auth 401, header validation 400, missing/invalid Idempotency-Key 400, GET 400/404, validate_e2ee_room 200/422, and health_probe", async () => {
    const adapter = new InAppMicroSurveyAdapter({ standaloneLocalOnly: true });
    const handlers = createF02RouteHandlers({ adapter });

    // 401 missing auth
    const r401 = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "idem-401" },
        body: JSON.stringify(makeEvaluateBody("tenant_alpha", 1)),
      })
    );
    expect(r401.status).toBe(401);

    // 400 missing Idempotency-Key
    const rNoKey = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha"),
        body: JSON.stringify(makeEvaluateBody("tenant_alpha", 1)),
      })
    );
    expect(rNoKey.status).toBe(400);

    // 400 invalid JSON
    const rBadJson = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-bad-json" }),
        body: "{bad-json",
      })
    );
    expect(rBadJson.status).toBe(400);

    // 403 X-Tenant-Id header mismatch
    const rHdrMismatch = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_alpha",
          "x-tenant-id": "tenant_other",
          "idempotency-key": "idem-mismatch",
        },
        body: JSON.stringify(makeEvaluateBody("tenant_alpha", 1)),
      })
    );
    expect(rHdrMismatch.status).toBe(403);

    // GET missing query param -> 400, GET unknown id -> 404, GET unauthenticated -> 401
    const rGet401 = await handlers.GET(new NextRequest(`${ROUTE_URL}?id=abc`, { method: "GET" }));
    expect(rGet401.status).toBe(401);
    const rGet400 = await handlers.GET(
      new NextRequest(ROUTE_URL, { method: "GET", headers: makeAuthHeaders("tenant_alpha") })
    );
    expect(rGet400.status).toBe(400);
    const rGet404 = await handlers.GET(
      new NextRequest(`${ROUTE_URL}?idempotencyKey=missing_key`, {
        method: "GET",
        headers: makeAuthHeaders("tenant_alpha"),
      })
    );
    expect(rGet404.status).toBe(404);

    // validate_e2ee_room (200) -> downgrade (422)
    const validRoom = {
      roomId: "room_route_1",
      tenantId: "tenant_alpha",
      groupId: "grp_route_1",
      epoch: 3,
      cipherSuite: "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
      securityMode: "e2ee_mls_ratchet",
      treeHashSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      allowDowngrade: false,
      memberCount: 3,
    };
    const rMlsOk = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-ok" }),
        body: JSON.stringify({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: { operation: "validate_e2ee_room", room: validRoom },
        }),
      })
    );
    expect(rMlsOk.status).toBe(200);

    const rMlsDowngrade = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-mls-dg" }),
        body: JSON.stringify({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: {
            operation: "validate_e2ee_room",
            room: { ...validRoom, epoch: 4, cipherSuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519" },
          },
        }),
      })
    );
    expect(rMlsDowngrade.status).toBe(422);

    // health_probe operation via POST + SSE error frame on invalid body
    const rProbe = await handlers.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-probe-1" }),
        body: JSON.stringify({
          schemaVersion: "v1",
          tenant_id: "tenant_alpha",
          payload: { operation: "health_probe" },
        }),
      })
    );
    expect(rProbe.status).toBe(200);

    const rSseErr = await handlers.POST(
      new NextRequest(`${ROUTE_URL}?stream=true`, {
        method: "POST",
        headers: makeAuthHeaders("tenant_alpha", { "idempotency-key": "idem-sse-err" }),
        body: JSON.stringify({ schemaVersion: "v99", tenant_id: "tenant_alpha", payload: {} }),
      })
    );
    expect(rSseErr.status).toBe(200);
    expect(await rSseErr.text()).toContain("event: error");
  });
});
