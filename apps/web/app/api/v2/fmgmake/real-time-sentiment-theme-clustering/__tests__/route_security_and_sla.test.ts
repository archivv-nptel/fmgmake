import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  F04_CLOUDEVENT_TYPE,
  F04_CONTRACT_VERSION,
  F04_ENTITY_NAME,
  F04_FEATURE_ID,
  F04_INFERENCE_P95_BUDGET_MS,
  OWN19_CONTRACT_ID,
} from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_schema";
import { RealTimeSentimentThemeClusteringService } from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_service";
import { setSentimentServiceForTesting } from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  isAuthzedEnabled: () => true,
  checkAuthzedHealth: async () => ({ status: "healthy" as const, latencyMs: 2 }),
}));

const BASE_URL = "http://localhost:3000/api/v2/fmgmake/real-time-sentiment-theme-clustering";

function makeValidBody(idx = 1) {
  return {
    schemaVersion: F04_CONTRACT_VERSION,
    surveyId: `surv_f04_${idx}`,
    maxThemes: 5,
    minConfidence: 0.5,
    responses: [
      { responseId: `r_${idx}_1`, text: "Checkout was slow and confusing", locale: "en-US" },
      { responseId: `r_${idx}_2`, text: "Great support team, fast answers", locale: "en-US" },
    ],
    openMls: {
      groupId: "grp_f04_route",
      epoch: 1,
      ciphersuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
      keyPackageThumbprint: "abcdef0123456789abcdef0123456789",
    },
  };
}

describe("R22-F04 Route Security (OWN-19 & IDOR), Streaming & P95 SLA", () => {
  beforeEach(() => {
    setSentimentServiceForTesting(new RealTimeSentimentThemeClusteringService());
  });

  test("returns OWN-19 metadata on GET health", async () => {
    const res = await GET(new NextRequest(BASE_URL, { method: "GET" }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.featureId).toBe(F04_FEATURE_ID);
    expect(data.entityName).toBe(F04_ENTITY_NAME);
    expect(data.cloudEventType).toBe(F04_CLOUDEVENT_TYPE);
    expect(data.own19.contractId).toBe(OWN19_CONTRACT_ID);
  });

  test("enforces auth, IDOR rejection, header sanitization, OpenMLS downgrade, and validation", async () => {
    const unauth = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "idempotency-key": "idem_u", "content-type": "application/json" },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(unauth.status).toBe(401);

    const idor = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_a",
          "x-tenant-id": "tenant_b",
          "idempotency-key": "idem_idor",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(idor.status).toBe(403);

    const ctrl = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_a",
          "idempotency-key": "idem_ctrl",
          "x-correlation-id": "bad\x07hdr",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(ctrl.status).toBe(400);

    const noKey = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "x-authenticated-tenant-id": "tenant_a", "content-type": "application/json" },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(noKey.status).toBe(400);

    const badJson = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": "fmg_tenant_k1.sec99",
          "idempotency-key": "idem_bad_json",
          "content-type": "application/json",
        },
        body: "{invalid",
      })
    );
    expect(badJson.status).toBe(400);

    const badSchema = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "x-api-key": "fmg_tenant_k1.sec99",
          "idempotency-key": "idem_bad_schema",
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...makeValidBody(), schemaVersion: "1.0.0" }),
      })
    );
    expect(badSchema.status).toBe(422);

    const badMls = makeValidBody();
    badMls.openMls.ciphersuite = "WEAK_NULL_SHA1";
    const mlsRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_a",
          "idempotency-key": "idem_bad_mls",
          "content-type": "application/json",
        },
        body: JSON.stringify(badMls),
      })
    );
    expect(mlsRes.status).toBe(403);
  });

  test("supports JSON, SSE, NDJSON streaming, idempotent replay, conflict 409, and P95 < 950ms SLA", async () => {
    const body = makeValidBody(1);
    const created = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_s",
          "idempotency-key": "idem_s_1",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(created.status).toBe(201);
    const createdData = await created.json();
    expect(createdData.schemaComplianceRate).toBeGreaterThan(0.95);

    const replay = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_s",
          "idempotency-key": "idem_s_1",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get("x-idempotent-replay")).toBe("true");

    const conflict = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_s",
          "idempotency-key": "idem_s_1",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody(2)),
      })
    );
    expect(conflict.status).toBe(409);

    const sseRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_s",
          "idempotency-key": "idem_s_sse",
          accept: "text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody(3)),
      })
    );
    expect(sseRes.status).toBe(200);
    expect(await sseRes.text()).toContain("event: clustered");

    const ndjsonRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_s",
          "idempotency-key": "idem_s_ndjson",
          accept: "application/x-ndjson",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody(4)),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    expect((await ndjsonRes.text()).trim().split("\n").length).toBeGreaterThanOrEqual(5);

    // P95 structured inference SLA (< 950ms) across 20 batches
    const latencies: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const res = await POST(
        new NextRequest(BASE_URL, {
          method: "POST",
          headers: {
            authorization: "Bearer tenant:tenant_sla",
            "idempotency-key": `idem_sla_${i}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(makeValidBody(100 + i)),
        })
      );
      expect(res.status).toBe(201);
      const data = await res.json();
      latencies.push(Number(data.inferenceLatencyMs));
    }
    const sorted = latencies.toSorted((a, b) => a - b);
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
    expect(p95).toBeLessThan(F04_INFERENCE_P95_BUDGET_MS);
  });
});
