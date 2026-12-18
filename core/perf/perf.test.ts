import { beforeEach, describe, expect, test } from "vitest";
import {
  AdaptiveEdgeCache,
  EdgePerfOptimizationService,
  InMemoryPerfBenchmarkRepository,
  PERF_BENCHMARK_TABLE,
  PERF_CLOUDEVENT_SOURCE,
  PERF_CLOUDEVENT_TYPE,
  PERF_OWNERSHIP,
  type PerfCloudEvent,
  SingleflightCoalescer,
  buildTenantScopedCacheKey,
  computeLatencyPercentiles,
  evaluateP95LatencySla,
} from "./index";

describe("core/perf (R22-F21 Edge Caching & Streaming Latency Optimization)", () => {
  let nowMs: number;
  let publishedEvents: PerfCloudEvent[];
  let service: EdgePerfOptimizationService;

  beforeEach(() => {
    nowMs = 1_700_000_000_000;
    publishedEvents = [];
    service = new EdgePerfOptimizationService({
      clock: () => nowMs,
      cacheConfig: {
        maxEntries: 4,
        defaultTtlMs: 5_000,
        defaultStaleWhileRevalidateMs: 10_000,
      },
      eventPublisher: (event) => {
        publishedEvents.push(event);
      },
    });
  });

  test("exposes canonical ownership metadata", () => {
    expect(service.getOwnershipMetadata()).toEqual({
      tier: "Core-Unique",
      contract: "internal.core.v1",
      authority: "CANONICAL-OWNER",
      featureCode: "R22-F21",
    });
    expect(PERF_OWNERSHIP.featureCode).toBe("R22-F21");
  });

  test("buildTenantScopedCacheKey prevents cross-tenant key collisions", () => {
    const keyA = buildTenantScopedCacheKey("org:1", "user:2");
    const keyB = buildTenantScopedCacheKey("org", "1:user:2");
    expect(keyA).not.toBe(keyB);
  });

  test("enforces strict tenant isolation so different organizations never share cached values", async () => {
    const first = await service.readCached(
      { organizationId: "org-alpha", key: "stream:feed:1" },
      async () => "alpha-secret-payload"
    );
    const second = await service.readCached(
      { organizationId: "org-beta", key: "stream:feed:1" },
      async () => "beta-secret-payload"
    );
    const alphaHit = await service.readCached(
      { organizationId: "org-alpha", key: "stream:feed:1" },
      async () => "should-not-run"
    );

    expect(first.status).toBe("MISS");
    expect(first.value).toBe("alpha-secret-payload");
    expect(second.status).toBe("MISS");
    expect(second.value).toBe("beta-secret-payload");
    expect(alphaHit.status).toBe("HIT");
    expect(alphaHit.value).toBe("alpha-secret-payload");
  });

  test("coalesces concurrent identical reads for the same tenant via singleflight", async () => {
    let loaderInvocations = 0;
    let releaseLoader: ((value: string) => void) | undefined;

    const loader = async (): Promise<string> => {
      loaderInvocations += 1;
      return new Promise<string>((resolve) => {
        releaseLoader = resolve;
      });
    };

    const p1 = service.readCached({ organizationId: "org-alpha", key: "hot-stream" }, loader);
    const p2 = service.readCached({ organizationId: "org-alpha", key: "hot-stream" }, loader);
    const p3 = service.readCached({ organizationId: "org-alpha", key: "hot-stream" }, loader);

    await Promise.resolve();
    expect(loaderInvocations).toBe(1);
    releaseLoader?.("coalesced-result");

    const results = await Promise.all([p1, p2, p3]);
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.value)).toEqual(["coalesced-result", "coalesced-result", "coalesced-result"]);

    const coalescedCount = results.filter((r) => r.coalesced).length;
    expect(coalescedCount).toBe(2);
    expect(service.getCacheStats("org-alpha").coalescedReads).toBe(2);
  });

  test("does not coalesce concurrent reads across different tenants", async () => {
    let alphaCalls = 0;
    let betaCalls = 0;

    const [alphaResult, betaResult] = await Promise.all([
      service.readCached({ organizationId: "org-alpha", key: "shared-id" }, async () => {
        alphaCalls += 1;
        return "alpha";
      }),
      service.readCached({ organizationId: "org-beta", key: "shared-id" }, async () => {
        betaCalls += 1;
        return "beta";
      }),
    ]);

    expect(alphaCalls).toBe(1);
    expect(betaCalls).toBe(1);
    expect(alphaResult.value).toBe("alpha");
    expect(betaResult.value).toBe("beta");
    expect(alphaResult.coalesced).toBe(false);
    expect(betaResult.coalesced).toBe(false);
  });

  test("singleflight clears failed in-flight promises so subsequent reads recover", async () => {
    const coalescer = new SingleflightCoalescer();
    let attempt = 0;

    await expect(
      coalescer.execute("org[5]:org-1|key:flaky", async () => {
        attempt += 1;
        throw new Error("transient upstream failure");
      })
    ).rejects.toThrow("transient upstream failure");

    expect(coalescer.getActiveCount()).toBe(0);

    const recovered = await coalescer.execute("org[5]:org-1|key:flaky", async () => {
      attempt += 1;
      return "recovered-data";
    });

    expect(attempt).toBe(2);
    expect(recovered.value).toBe("recovered-data");
    expect(recovered.coalesced).toBe(false);
  });

  test("serves stale-while-revalidate entries immediately and refreshes in background", async () => {
    let version = 0;
    const loadVersion = async (): Promise<string> => {
      version += 1;
      return `payload-v${version}`;
    };

    const initial = await service.readCached(
      {
        organizationId: "org-swr",
        key: "doc:1",
        ttlMs: 1_000,
        staleWhileRevalidateMs: 5_000,
      },
      loadVersion
    );
    expect(initial.status).toBe("MISS");
    expect(initial.value).toBe("payload-v1");

    // Advance into stale window (1_500ms > ttl 1_000ms, < ttl+swr 6_000ms)
    nowMs += 1_500;
    const stale = await service.readCached(
      {
        organizationId: "org-swr",
        key: "doc:1",
        ttlMs: 1_000,
        staleWhileRevalidateMs: 5_000,
      },
      loadVersion
    );
    expect(stale.status).toBe("STALE");
    expect(stale.value).toBe("payload-v1");
    expect(stale.revalidating).toBe(true);

    // Let background revalidation microtasks finish
    await Promise.resolve();
    await Promise.resolve();

    const refreshed = await service.readCached(
      {
        organizationId: "org-swr",
        key: "doc:1",
        ttlMs: 1_000,
        staleWhileRevalidateMs: 5_000,
      },
      loadVersion
    );
    expect(refreshed.status).toBe("HIT");
    expect(refreshed.value).toBe("payload-v2");
  });

  test("adaptive LRU evicts least-recently-used entry when capacity is reached", async () => {
    const cache = new AdaptiveEdgeCache({
      maxEntries: 2,
      defaultTtlMs: 60_000,
      defaultStaleWhileRevalidateMs: 0,
      clock: () => nowMs,
    });

    await cache.readThrough({ organizationId: "org-lru", key: "k1" }, async () => "v1");
    await cache.readThrough({ organizationId: "org-lru", key: "k2" }, async () => "v2");

    // Touch k1 so k2 becomes least-recently-used
    const hitK1 = await cache.readThrough({ organizationId: "org-lru", key: "k1" }, async () => "v1-new");
    expect(hitK1.status).toBe("HIT");

    // Insert k3 -> should evict k2
    await cache.readThrough({ organizationId: "org-lru", key: "k3" }, async () => "v3");

    const k2AfterEviction = await cache.readThrough(
      { organizationId: "org-lru", key: "k2" },
      async () => "v2-reloaded"
    );
    expect(k2AfterEviction.status).toBe("MISS");
    expect(k2AfterEviction.value).toBe("v2-reloaded");
    expect(cache.getStats("org-lru").evictions).toBeGreaterThanOrEqual(1);
  });

  test("tag-based invalidation removes matching entries only for target tenant and emits CloudEvent", async () => {
    await service.readCached(
      { organizationId: "org-a", key: "p1", tags: ["catalog", "featured"] },
      async () => "a-1"
    );
    await service.readCached({ organizationId: "org-a", key: "p2", tags: ["profile"] }, async () => "a-2");
    await service.readCached({ organizationId: "org-b", key: "p1", tags: ["catalog"] }, async () => "b-1");

    const invalidation = service.invalidateTags("org-a", ["catalog"]);
    expect(invalidation.invalidatedCount).toBe(1);
    expect(invalidation.event.type).toBe(PERF_CLOUDEVENT_TYPE);
    expect(invalidation.event.source).toBe(PERF_CLOUDEVENT_SOURCE);
    expect(invalidation.event.organizationid).toBe("org-a");
    expect(invalidation.event.data.action).toBe("cache.invalidated");

    // org-a p1 should miss now
    const a1Reload = await service.readCached({ organizationId: "org-a", key: "p1" }, async () => "a-1-new");
    expect(a1Reload.status).toBe("MISS");

    // org-a p2 (different tag) and org-b p1 (different tenant) should still HIT
    const a2Hit = await service.readCached({ organizationId: "org-a", key: "p2" }, async () => "unused");
    const b1Hit = await service.readCached({ organizationId: "org-b", key: "p1" }, async () => "unused");
    expect(a2Hit.status).toBe("HIT");
    expect(b1Hit.status).toBe("HIT");
  });

  test("records streaming chunk latency benchmark into fmgmake_perf_benchmark_runs_f21 and passes >=40% P95 SLA", () => {
    const { run, event } = service.recordBenchmarkRun({
      organizationId: "org-bench",
      endpoint: "/api/v2/fmgmake/stream",
      baselineLatenciesMs: [220, 240, 250, 260, 280, 300, 310, 320, 350, 400],
      optimizedLatenciesMs: [80, 90, 95, 100, 110, 115, 120, 130, 140, 160],
      streamChunks: [
        { chunkIndex: 0, byteLength: 512, latencyMs: 28 },
        { chunkIndex: 1, byteLength: 1024, latencyMs: 14 },
        { chunkIndex: 2, byteLength: 1024, latencyMs: 16 },
      ],
      cacheHitRate: 0.85,
      coalescedRequests: 12,
      metadata: { region: "ap-south-1", streaming: true },
    });

    expect(run.tableName).toBe(PERF_BENCHMARK_TABLE);
    expect(run.organizationId).toBe("org-bench");
    expect(run.baselineMetrics.p95Ms).toBe(400);
    expect(run.optimizedMetrics.p95Ms).toBe(160);
    expect(run.sla.passed).toBe(true);
    expect(run.sla.p95ReductionPercent).toBe(60);
    expect(run.firstChunkLatencyMs).toBe(28);
    expect(run.avgInterChunkLatencyMs).toBe(15);
    expect(run.totalStreamDurationMs).toBe(58);
    expect(run.streamChunkCount).toBe(3);

    expect(event.type).toBe(PERF_CLOUDEVENT_TYPE);
    expect(event.data.action).toBe("benchmark.recorded");
    expect(event.data.benchmarkId).toBe(run.id);
    expect(publishedEvents).toHaveLength(1);
  });

  test("SLA evaluator handles exact 40% pass boundary and <40% failure accurately", () => {
    const exactPass = evaluateP95LatencySla(500, 300);
    expect(exactPass.passed).toBe(true);
    expect(exactPass.p95ReductionPercent).toBe(40);
    expect(exactPass.marginPercent).toBe(0);

    const fail = evaluateP95LatencySla(500, 325);
    expect(fail.passed).toBe(false);
    expect(fail.p95ReductionPercent).toBe(35);
    expect(fail.marginPercent).toBe(-5);
  });

  test("repository enforces strict tenant scoping across benchmark records", () => {
    const repo = new InMemoryPerfBenchmarkRepository();
    const scopedService = new EdgePerfOptimizationService({
      repository: repo,
      clock: () => nowMs,
    });

    const { run: alphaRun } = scopedService.recordBenchmarkRun({
      organizationId: "org-alpha",
      endpoint: "/stream/a",
      baselineLatenciesMs: [200, 300],
      optimizedLatenciesMs: [80, 120],
    });
    scopedService.recordBenchmarkRun({
      organizationId: "org-beta",
      endpoint: "/stream/b",
      baselineLatenciesMs: [250, 350],
      optimizedLatenciesMs: [100, 140],
    });

    expect(scopedService.getBenchmarkRun("org-alpha", alphaRun.id)?.id).toBe(alphaRun.id);
    expect(scopedService.getBenchmarkRun("org-beta", alphaRun.id)).toBeUndefined();
    expect(scopedService.listBenchmarkRuns("org-alpha")).toHaveLength(1);
    expect(scopedService.listBenchmarkRuns("org-beta")).toHaveLength(1);
    expect(repo.countByOrganization("org-alpha")).toBe(1);
  });

  test("emits tenant-scoped CloudEvents for standalone SLA evaluations", () => {
    const { evaluation, event } = service.evaluateSla("org-sla", 250, 125);
    expect(evaluation.passed).toBe(true);
    expect(evaluation.p95ReductionPercent).toBe(50);
    expect(event.specversion).toBe("1.0");
    expect(event.type).toBe(PERF_CLOUDEVENT_TYPE);
    expect(event.organizationid).toBe("org-sla");
    expect(service.getEmittedEvents("org-sla")).toHaveLength(1);
    expect(service.getEmittedEvents("org-other")).toHaveLength(0);
  });

  test("validates empty organizationId, empty latency arrays, and non-positive baseline", () => {
    expect(() => buildTenantScopedCacheKey("   ", "key")).toThrow("organizationId is required");
    expect(() => computeLatencyPercentiles([])).toThrow(
      "Latency samples must contain at least one measurement"
    );
    expect(() => evaluateP95LatencySla(0, 10)).toThrow(
      "baselineP95Ms must be a finite number greater than 0"
    );
  });
});
