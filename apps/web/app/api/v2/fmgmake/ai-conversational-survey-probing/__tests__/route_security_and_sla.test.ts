import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  F03_CLOUDEVENT_TYPE,
  F03_CONTRACT_VERSION,
  F03_ENTITY_NAME,
  F03_FEATURE_ID,
  F03_PROPAGATION_P95_BUDGET_MS,
  F03_RECONNECT_CATCHUP_BUDGET_MS,
  OWN19_CONTRACT_ID,
  decodeWsBinaryFrame,
} from "../../../../../../../../core/ai/ai_conversational_survey_probing_schema";
import { AiConversationalSurveyProbingService } from "../../../../../../../../core/ai/ai_conversational_survey_probing_service";
import { setProbingServiceForTesting } from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  isAuthzedEnabled: () => true,
  checkAuthzedHealth: async () => ({ status: "healthy" as const, latencyMs: 2 }),
}));

const BASE_URL = "http://localhost:3000/api/v2/fmgmake/ai-conversational-survey-probing";

function makeValidBody(sessionId = "sess_route_01", opIndex = 1) {
  return {
    schemaVersion: F03_CONTRACT_VERSION,
    sessionId,
    surveyId: "surv_route_01",
    respondentPrompt: "Onboarding wizard skipped step 2",
    maxProbes: 2,
    deltas: [
      {
        opId: `op_route_${sessionId}_${opIndex}`,
        nodeId: "node_client_1",
        lamportClock: opIndex,
        vectorClock: { node_client_1: opIndex },
        fieldPath: "q1.onboarding",
        value: `step_issue_${opIndex}`,
        deleted: false,
      },
    ],
    openMls: {
      groupId: "grp_f03_route",
      epoch: 1,
      ciphersuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
      keyPackageThumbprint: "abcdef0123456789abcdef0123456789",
    },
  };
}

describe("R22-F03 Route Security (OWN-19 & IDOR), Streaming & SLA Benchmarks", () => {
  beforeEach(() => {
    setProbingServiceForTesting(new AiConversationalSurveyProbingService());
  });

  test("returns OWN-19 contract metadata on GET ?mode=health", async () => {
    const req = new NextRequest(`${BASE_URL}?mode=health`, { method: "GET" });
    const res = await GET(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.featureId).toBe(F03_FEATURE_ID);
    expect(data.entityName).toBe(F03_ENTITY_NAME);
    expect(data.cloudEventType).toBe(F03_CLOUDEVENT_TYPE);
    expect(data.own19.contractId).toBe(OWN19_CONTRACT_ID);
    expect(data.authzed.status).toBe("healthy");
  });

  test("enforces tenant auth, IDOR rejection, header sanitization, and OpenMLS downgrade checks", async () => {
    // 1. Missing auth -> 401
    const unauth = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "idempotency-key": "idem_unauth", "content-type": "application/json" },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(unauth.status).toBe(401);

    // 2. IDOR cross-tenant header spoof -> 403
    const idor = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_alpha",
          "x-tenant-id": "tenant_victim",
          "idempotency-key": "idem_idor",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(idor.status).toBe(403);

    // 3. Control character injection in header -> 400
    const ctrlReq = new NextRequest(BASE_URL, {
      method: "POST",
      headers: {
        authorization: "Bearer tenant:tenant_alpha",
        "idempotency-key": "idem_ok",
        "x-correlation-id": "bad\x07corr",
        "content-type": "application/json",
      },
      body: JSON.stringify(makeValidBody()),
    });
    const ctrlRes = await POST(ctrlReq);
    expect(ctrlRes.status).toBe(400);

    // 4. OpenMLS downgrade -> 403
    const badMlsBody = makeValidBody();
    badMlsBody.openMls.ciphersuite = "WEAK_RC4_MD5";
    const mlsRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_alpha",
          "idempotency-key": "idem_bad_mls",
          "content-type": "application/json",
        },
        body: JSON.stringify(badMlsBody),
      })
    );
    expect(mlsRes.status).toBe(403);
  });

  test("supports JSON, SSE, NDJSON, WebSocket binary streaming, idempotent replay, and tenant-isolated GET catch-up", async () => {
    // Initial POST (JSON)
    const body = makeValidBody("sess_stream_01", 1);
    const postRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_1",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(postRes.status).toBe(201);
    const postData = await postRes.json();
    expect(postData.cloudEvent.type).toBe(F03_CLOUDEVENT_TYPE);
    expect(postData.idempotentReplay).toBe(false);

    // Idempotent replay (same key + same payload) -> 200
    const replayRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_1",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");

    // SSE stream mode
    const sseRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_sse",
          accept: "text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody("sess_stream_01", 2)),
      })
    );
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: snapshot_compacted");
    expect(sseText).toContain("event: result");

    // NDJSON stream mode
    const ndjsonRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_ndjson",
          accept: "application/x-ndjson",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody("sess_stream_01", 3)),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    const ndjsonLines = (await ndjsonRes.text()).trim().split("\n");
    expect(ndjsonLines.length).toBeGreaterThanOrEqual(5);

    // WebSocket binary stream mode
    const binRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_bin",
          accept: "application/octet-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody("sess_stream_01", 4)),
      })
    );
    expect(binRes.status).toBe(200);
    const binBytes = new Uint8Array(await binRes.arrayBuffer());
    const decoded = decodeWsBinaryFrame(binBytes);
    expect(decoded.frameType).toBe("SNAPSHOT");

    // GET reconnect catch-up by owning tenant -> 200 (<250ms)
    const catchUpStart = performance.now();
    const catchUpRes = await GET(
      new NextRequest(`${BASE_URL}?sessionId=sess_stream_01&sinceLamportClock=1`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_stream" },
      })
    );
    const catchUpElapsed = performance.now() - catchUpStart;
    expect(catchUpRes.status).toBe(200);
    expect(catchUpElapsed).toBeLessThan(F03_RECONNECT_CATCHUP_BUDGET_MS);

    // IDOR: Another tenant attempting to read sess_stream_01 -> 404 (isolated namespace)
    const crossTenantGet = await GET(
      new NextRequest(`${BASE_URL}?sessionId=sess_stream_01&sinceLamportClock=0`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_attacker" },
      })
    );
    expect(crossTenantGet.status).toBe(404);
  });

  test("meets SLA: P95 state propagation < 45ms across 50 concurrent sessions", async () => {
    // Warm up JIT before measuring 50 concurrent sessions
    await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_sla",
          "idempotency-key": "idem_sla_warmup",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody("sess_sla_warmup", 1)),
      })
    );

    const sessionCount = 50;
    const latencies: number[] = [];

    const tasks = Array.from({ length: sessionCount }, async (_, idx) => {
      const res = await POST(
        new NextRequest(BASE_URL, {
          method: "POST",
          headers: {
            authorization: "Bearer tenant:tenant_sla",
            "idempotency-key": `idem_sla_${idx}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(makeValidBody(`sess_sla_${idx}`, 1)),
        })
      );
      expect(res.status).toBe(201);
      const data = await res.json();
      latencies.push(Number(data.propagationLatencyMs));
    });

    await Promise.all(tasks);
    const sortedLatencies = latencies.toSorted((a, b) => a - b);
    const p95Index = Math.min(sortedLatencies.length - 1, Math.ceil(sortedLatencies.length * 0.95) - 1);
    const p95Ms = sortedLatencies[p95Index] ?? 0;

    expect(p95Ms).toBeLessThan(F03_PROPAGATION_P95_BUDGET_MS);
  });

  test("handles validation, malformed JSON, missing idempotency key, conflict 409, and gateway/api-key auth paths", async () => {
    // Missing Idempotency-Key -> 400
    const noKey = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "x-authenticated-tenant-id": "tenant_gw", "content-type": "application/json" },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(noKey.status).toBe(400);

    // Invalid JSON -> 400
    const badJson = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": "fmg_tenant_apikey1.secret99",
          "idempotency-key": "idem_bad_json",
          "content-type": "application/json",
        },
        body: "{not-json",
      })
    );
    expect(badJson.status).toBe(400);

    // Invalid schema version -> 422
    const badSchema = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": "fmg_tenant_apikey1.secret99",
          "idempotency-key": "idem_bad_schema",
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...makeValidBody(), schemaVersion: "1.0.0" }),
      })
    );
    expect(badSchema.status).toBe(422);

    // First valid call then conflict 409 on same Idempotency-Key with different payload
    const okRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "x-authenticated-tenant-id": "tenant_gw",
          "idempotency-key": "idem_conflict_route",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody("sess_conflict", 1)),
      })
    );
    expect(okRes.status).toBe(201);

    const conflictRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "x-authenticated-tenant-id": "tenant_gw",
          "idempotency-key": "idem_conflict_route",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody("sess_conflict", 2)),
      })
    );
    expect(conflictRes.status).toBe(409);

    // GET validation errors: missing sessionId -> 400, negative sinceLamportClock -> 400
    const noSess = await GET(
      new NextRequest(BASE_URL, {
        method: "GET",
        headers: { "x-authenticated-tenant-id": "tenant_gw" },
      })
    );
    expect(noSess.status).toBe(400);

    const badClock = await GET(
      new NextRequest(`${BASE_URL}?sessionId=sess_conflict&sinceLamportClock=-5`, {
        method: "GET",
        headers: { "x-authenticated-tenant-id": "tenant_gw" },
      })
    );
    expect(badClock.status).toBe(400);
  });
});
