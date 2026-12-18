import { beforeEach, describe, expect, test } from "vitest";
import { resetPerfServiceForTests } from "./handlers";
import { GET, POST } from "./route";

const ROUTE_URL = "https://meridian.local/api/v2/fmgmake/edge-caching-streaming-latency-optimization";

interface JsonBody {
  readonly ok: boolean;
  readonly error?: string;
  readonly table?: string;
  readonly organizationId?: string;
  readonly runs?: ReadonlyArray<{
    readonly id: string;
    readonly organizationId: string;
    readonly sla: { readonly passed: boolean; readonly p95ReductionPercent: number };
  }>;
  readonly latestSla?: {
    readonly passed: boolean;
    readonly p95ReductionPercent: number;
  } | null;
  readonly run?: {
    readonly id: string;
    readonly tableName: string;
    readonly sla: { readonly passed: boolean; readonly p95ReductionPercent: number };
  };
  readonly evaluation?: {
    readonly passed: boolean;
    readonly p95ReductionPercent: number;
  };
  readonly event?: {
    readonly type: string;
    readonly organizationid: string;
  };
  readonly result?: {
    readonly status: string;
    readonly value: unknown;
  };
  readonly invalidatedCount?: number;
  readonly events?: ReadonlyArray<{ readonly type: string }>;
}

describe("API Route /api/v2/fmgmake/edge-caching-streaming-latency-optimization", () => {
  beforeEach(() => {
    resetPerfServiceForTests();
  });

  test("GET returns 400 when organizationId is missing", async () => {
    const response = await GET(new Request(ROUTE_URL, { method: "GET" }));
    const body = (await response.json()) as JsonBody;

    expect(response.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error).toContain("organizationId");
  });

  test("POST records a benchmark run and GET retrieves it with SLA verification and CloudEvent", async () => {
    const postResponse = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "record_benchmark",
          organizationId: "org-101",
          endpoint: "/api/v2/fmgmake/stream",
          baselineLatenciesMs: [200, 250, 300, 350, 400],
          optimizedLatenciesMs: [80, 100, 120, 140, 160],
          streamChunks: [
            { chunkIndex: 0, byteLength: 512, latencyMs: 22 },
            { chunkIndex: 1, byteLength: 1024, latencyMs: 11 },
          ],
        }),
      })
    );

    const postBody = (await postResponse.json()) as JsonBody;
    expect(postResponse.status).toBe(201);
    expect(postBody.ok).toBe(true);
    expect(postBody.run?.tableName).toBe("fmgmake_perf_benchmark_runs_f21");
    expect(postBody.run?.sla.passed).toBe(true);
    expect(postBody.run?.sla.p95ReductionPercent).toBe(60);
    expect(postBody.event?.type).toBe("com.meridian.r22.edge_caching_streaming_latency_optimization.v1");

    const getResponse = await GET(
      new Request(`${ROUTE_URL}?organizationId=org-101&includeEvents=true`, {
        method: "GET",
      })
    );
    const getBody = (await getResponse.json()) as JsonBody;

    expect(getResponse.status).toBe(200);
    expect(getBody.ok).toBe(true);
    expect(getBody.table).toBe("fmgmake_perf_benchmark_runs_f21");
    expect(getBody.runs).toHaveLength(1);
    expect(getBody.latestSla?.passed).toBe(true);
    expect(getBody.events).toHaveLength(1);
  });

  test("POST evaluate_sla reports failure when P95 latency reduction is under 40%", async () => {
    const response = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-organization-id": "org-sla",
        },
        body: JSON.stringify({
          action: "evaluate_sla",
          baselineP95Ms: 400,
          optimizedP95Ms: 280,
        }),
      })
    );

    const body = (await response.json()) as JsonBody;
    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.evaluation?.passed).toBe(false);
    expect(body.evaluation?.p95ReductionPercent).toBe(30);
    expect(body.event?.organizationid).toBe("org-sla");
  });

  test("POST cache_probe and invalidate_tags enforce tenant-scoped caching and invalidation", async () => {
    const missResp = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "cache_probe",
          organizationId: "org-cache-a",
          key: "catalog:top",
          tags: ["catalog"],
          value: { items: [1, 2, 3] },
        }),
      })
    );
    const missBody = (await missResp.json()) as JsonBody;
    expect(missResp.status).toBe(200);
    expect(missBody.result?.status).toBe("MISS");

    const hitResp = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "cache_probe",
          organizationId: "org-cache-a",
          key: "catalog:top",
          value: { items: [99] },
        }),
      })
    );
    const hitBody = (await hitResp.json()) as JsonBody;
    expect(hitBody.result?.status).toBe("HIT");
    expect(hitBody.result?.value).toEqual({ items: [1, 2, 3] });

    const invResp = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "invalidate_tags",
          organizationId: "org-cache-a",
          tags: ["catalog"],
        }),
      })
    );
    const invBody = (await invResp.json()) as JsonBody;
    expect(invResp.status).toBe(200);
    expect(invBody.invalidatedCount).toBe(1);
    expect(invBody.event?.type).toBe("com.meridian.r22.edge_caching_streaming_latency_optimization.v1");
  });

  test("GET strictly isolates benchmark runs across organizations", async () => {
    await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId: "org-alpha",
          endpoint: "/stream",
          baselineLatenciesMs: [300, 400],
          optimizedLatenciesMs: [100, 150],
        }),
      })
    );

    const betaResponse = await GET(new Request(`${ROUTE_URL}?organizationId=org-beta`, { method: "GET" }));
    const betaBody = (await betaResponse.json()) as JsonBody;

    expect(betaResponse.status).toBe(200);
    expect(betaBody.runs).toHaveLength(0);
    expect(betaBody.latestSla).toBeNull();
  });

  test("POST returns 400 on malformed JSON or unsupported action", async () => {
    const badJsonResp = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(badJsonResp.status).toBe(400);

    const unsupportedResp = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId: "org-1",
          action: "unknown_op",
        }),
      })
    );
    const unsupportedBody = (await unsupportedResp.json()) as JsonBody;
    expect(unsupportedResp.status).toBe(400);
    expect(unsupportedBody.ok).toBe(false);
    expect(unsupportedBody.error).toContain("Unsupported action");
  });
});
