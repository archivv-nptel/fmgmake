import { NextRequest } from "next/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AmpForEmailFederationAdapter } from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_adapter";
import {
  F06_CLOUDEVENT_TYPE,
  F06_COMPLEX_QUERY_P95_BUDGET_MS,
  F06_CONTRACT_VERSION,
  F06_FALLBACK_BUDGET_MS,
  F06_FEATURE_ID,
  computeReciprocalRankFusion,
  createBitset,
  extractSetBits,
  intersectBitsets,
  setBit,
} from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_schema";
import { AmpForEmailInteractivePollsService } from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_service";
import { setAmpPollServiceForTesting } from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  isAuthzedEnabled: () => true,
  checkAuthzedHealth: async () => ({ status: "healthy" as const, latencyMs: 2 }),
}));

const ROUTE_URL = "https://app.formbricks.local/api/v2/fmgmake/amp-for-email-interactive-1-click-polls";

function makePostRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(ROUTE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

afterEach(() => {
  setAmpPollServiceForTesting(null);
});

describe("R22-F06 route security, streaming, REST cursor API & SLA benchmarks", () => {
  test("returns OWN-19 metadata and AuthZed health on GET ?mode=health", async () => {
    const req = new NextRequest(`${ROUTE_URL}?mode=health`, { method: "GET" });
    const res = await GET(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe("healthy");
    expect(data.featureId).toBe(F06_FEATURE_ID);
    expect(data.cloudEventType).toBe(F06_CLOUDEVENT_TYPE);
    expect(data.own19.reuseEntity).toBe("R22-E006");
    expect(data.authzed.status).toBe("healthy");
    expect(data.slaBudgets.memoryCeilingMb).toBe(512);
  });

  test("enforces 401 missing auth, 403 IDOR mismatch, 400 control-char headers, and 403 OpenMLS downgrade", async () => {
    const validBody = {
      schemaVersion: F06_CONTRACT_VERSION,
      pollId: "poll_sec_01",
      queryText: "amp poll",
    };

    // 401 missing credentials
    const unauth = await POST(makePostRequest(validBody, { "idempotency-key": "k_1" }));
    expect(unauth.status).toBe(401);

    // 403 IDOR x-tenant-id mismatch
    const idor = await POST(
      makePostRequest(validBody, {
        authorization: "Bearer tenant:tenant_alpha",
        "x-tenant-id": "tenant_beta",
        "idempotency-key": "k_2",
      })
    );
    expect(idor.status).toBe(403);
    const idorJson = await idor.json();
    expect(idorJson.error.code).toBe("IDOR_TENANT_MISMATCH");

    // 400 control character in header
    const ctrlReq = makePostRequest(validBody, {
      "x-authenticated-tenant-id": "tenant_alpha",
      "idempotency-key": "k_3",
    });
    vi.spyOn(ctrlReq.headers, "get").mockImplementation((name: string) => {
      if (name.toLowerCase() === "x-tenant-id") {
        return "tenant_alpha\u0007injected";
      }
      if (name.toLowerCase() === "x-authenticated-tenant-id") {
        return "tenant_alpha";
      }
      if (name.toLowerCase() === "idempotency-key") {
        return "k_3";
      }
      return null;
    });
    const ctrlRes = await POST(ctrlReq);
    expect(ctrlRes.status).toBe(400);
    const ctrlJson = await ctrlRes.json();
    expect(ctrlJson.error.code).toBe("INVALID_HEADER_CONTROL_CHARS");

    // 403 OpenMLS ciphersuite downgrade
    const downgrade = await POST(
      makePostRequest(
        {
          ...validBody,
          openMls: {
            groupId: "grp_01",
            epoch: 1,
            ciphersuite: "MLS_128_LEGACY_SHA1_UNSAFE",
            keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
          },
        },
        {
          "x-api-key": "fmg_tenant_tenant_alpha.secret99",
          "idempotency-key": "k_4",
        }
      )
    );
    expect(downgrade.status).toBe(403);
    const downgradeJson = await downgrade.json();
    expect(downgradeJson.error.code).toBe("OPENMLS_DOWNGRADE_REJECTED");

    // 400 missing Idempotency-Key & 400 invalid JSON & 422 schema error
    const noKey = await POST(makePostRequest(validBody, { authorization: "Bearer tenant:tenant_alpha" }));
    expect(noKey.status).toBe(400);

    const badJson = await POST(
      makePostRequest("{broken-json", {
        authorization: "Bearer tenant:tenant_alpha",
        "idempotency-key": "k_5",
      })
    );
    expect(badJson.status).toBe(400);

    const badSchema = await POST(
      makePostRequest(
        { schemaVersion: "1.0.0", pollId: "poll_sec_01", queryText: "amp" },
        { authorization: "Bearer tenant:tenant_alpha", "idempotency-key": "k_6" }
      )
    );
    expect(badSchema.status).toBe(422);
  });

  test("supports JSON, SSE, NDJSON progress streaming, idempotency 200/409, and REST cursor pagination", async () => {
    setAmpPollServiceForTesting(new AmpForEmailInteractivePollsService());

    const basePayload = {
      schemaVersion: F06_CONTRACT_VERSION,
      pollId: "poll_stream_01",
      queryText: "amp gmail enterprise",
      limit: 2,
    };

    // JSON 201
    const jsonRes = await POST(
      makePostRequest(basePayload, {
        authorization: "Bearer tenant:tenant_stream",
        "x-tenant-id": "tenant_stream",
        "idempotency-key": "idem_json_1",
      })
    );
    expect(jsonRes.status).toBe(201);
    const created = await jsonRes.json();
    expect(created.items).toHaveLength(2);
    expect(created.pagination.nextCursor).toBeTruthy();

    // Idempotent replay 200
    const replayRes = await POST(
      makePostRequest(basePayload, {
        authorization: "Bearer tenant:tenant_stream",
        "idempotency-key": "idem_json_1",
      })
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");

    // Idempotency conflict 409
    const conflictRes = await POST(
      makePostRequest(
        { ...basePayload, queryText: "altered query" },
        {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_json_1",
        }
      )
    );
    expect(conflictRes.status).toBe(409);

    // SSE stream
    const sseRes = await POST(
      makePostRequest(basePayload, {
        authorization: "Bearer tenant:tenant_stream",
        "idempotency-key": "idem_sse_1",
        accept: "text/event-stream",
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: planning");
    expect(sseText).toContain("event: result");

    // NDJSON stream
    const ndjsonRes = await POST(
      makePostRequest(basePayload, {
        authorization: "Bearer tenant:tenant_stream",
        "idempotency-key": "idem_ndjson_1",
        accept: "application/x-ndjson",
      })
    );
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
    const ndjsonLines = (await ndjsonRes.text()).trim().split("\n");
    expect(ndjsonLines.length).toBeGreaterThanOrEqual(6);

    // REST Cursor API GET page 2
    const page2Req = new NextRequest(
      `${ROUTE_URL}?queryId=${encodeURIComponent(created.queryId)}&cursor=${encodeURIComponent(created.pagination.nextCursor)}&limit=2`,
      {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_stream" },
      }
    );
    const page2Res = await GET(page2Req);
    expect(page2Res.status).toBe(200);
    const page2Data = await page2Res.json();
    expect(page2Data.pagination.offset).toBe(2);
    expect(page2Data.items).toHaveLength(2);

    // Cross-tenant GET -> 403, missing queryId -> 400, bad limit -> 400, unknown query -> 404
    const crossTenantGet = await GET(
      new NextRequest(`${ROUTE_URL}?queryId=${encodeURIComponent(created.queryId)}`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_intruder" },
      })
    );
    expect(crossTenantGet.status).toBe(403);

    const badLimitGet = await GET(
      new NextRequest(`${ROUTE_URL}?queryId=${encodeURIComponent(created.queryId)}&limit=999`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_stream" },
      })
    );
    expect(badLimitGet.status).toBe(400);

    const missingQueryGet = await GET(
      new NextRequest(`${ROUTE_URL}?queryId=qry_nonexistent`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_stream" },
      })
    );
    expect(missingQueryGet.status).toBe(404);
  });

  test("meets SLA budgets: P95 complex bitmap+RRF query < 120ms and SES-2 fallback < 500ms", async () => {
    // Scaled bitmap intersection (16,384 bits x 4 bitsets) + RRF (4 sources x 250 items)
    const latenciesMs: number[] = [];
    for (let iter = 0; iter < 25; iter += 1) {
      const t0 = performance.now();
      const bitsets = [
        createBitset(16_384),
        createBitset(16_384),
        createBitset(16_384),
        createBitset(16_384),
      ];
      for (let i = 0; i < 16_384; i += 3) {
        setBit(bitsets[0], i);
        if (i % 6 === 0) {
          setBit(bitsets[1], i);
        }
        if (i % 9 === 0) {
          setBit(bitsets[2], i);
        }
        if (i % 12 === 0) {
          setBit(bitsets[3], i);
        }
      }
      const intersected = intersectBitsets(bitsets);
      const matched = extractSetBits(intersected);
      const rrfInputs = [
        "amp_email_votes",
        "formbricks_responses",
        "crm_contact_segments",
        "campaign_events",
      ].map((source, sIdx) => ({
        source,
        items: matched.slice(0, 250).map((docIdx, rIdx) => ({
          docId: `doc_${docIdx}`,
          rank: ((rIdx + sIdx * 7) % 250) + 1,
        })),
      }));
      const fused = computeReciprocalRankFusion(rrfInputs, 60);
      expect(fused.length).toBeGreaterThan(0);
      latenciesMs.push(performance.now() - t0);
    }

    const sortedLatencies = latenciesMs.toSorted((a, b) => a - b);
    const p95Index = Math.min(sortedLatencies.length - 1, Math.ceil(sortedLatencies.length * 0.95) - 1);
    expect(sortedLatencies[p95Index]).toBeLessThan(F06_COMPLEX_QUERY_P95_BUDGET_MS);

    // End-to-end SES-2 degraded Formbricks pool fallback via POST < 500ms
    const degradedService = new AmpForEmailInteractivePollsService({
      adapter: new AmpForEmailFederationAdapter({
        poolTimeoutMs: 50,
        poolFetcher: async () =>
          new Promise((resolve) => {
            setTimeout(() => resolve([]), 5_000);
          }),
      }),
    });
    setAmpPollServiceForTesting(degradedService);

    const fallbackStart = performance.now();
    const fallbackRes = await POST(
      makePostRequest(
        {
          schemaVersion: F06_CONTRACT_VERSION,
          pollId: "poll_sla_fallback",
          queryText: "amp poll fallback",
        },
        {
          authorization: "Bearer tenant:tenant_sla",
          "idempotency-key": "idem_sla_fallback_1",
        }
      )
    );
    const fallbackElapsed = performance.now() - fallbackStart;
    expect(fallbackRes.status).toBe(201);
    expect(fallbackElapsed).toBeLessThan(F06_FALLBACK_BUDGET_MS);
    const fallbackJson = await fallbackRes.json();
    expect(fallbackJson.degradedFallback).toBe(true);
    expect(fallbackJson.status).toBe("DEGRADED_FALLBACK");
  });
});
