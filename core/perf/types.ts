export const PERF_OWNERSHIP = {
  tier: "Core-Unique",
  contract: "internal.core.v1",
  authority: "CANONICAL-OWNER",
  featureCode: "R22-F21",
} as const;

export const PERF_BENCHMARK_TABLE = "fmgmake_perf_benchmark_runs_f21" as const;

export const PERF_CLOUDEVENT_TYPE =
  "com.meridian.r22.edge_caching_streaming_latency_optimization.v1" as const;

export const PERF_CLOUDEVENT_SOURCE = "internal.core.v1/core/perf" as const;

export const DEFAULT_SLA_P95_REDUCTION_TARGET_PERCENT = 40 as const;

export type CacheReadStatus = "HIT" | "STALE" | "MISS" | "COALESCED";

export interface EdgeCacheConfig {
  readonly maxEntries: number;
  readonly defaultTtlMs: number;
  readonly defaultStaleWhileRevalidateMs: number;
  readonly clock?: () => number;
}

export interface EdgeCacheEntry<T = unknown> {
  readonly scopedKey: string;
  readonly rawKey: string;
  readonly organizationId: string;
  readonly value: T;
  readonly tags: readonly string[];
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly staleUntilMs: number;
  lastAccessedAtMs: number;
  hitCount: number;
}

export interface EdgeCacheReadOptions {
  readonly organizationId: string;
  readonly key: string;
  readonly tags?: readonly string[];
  readonly ttlMs?: number;
  readonly staleWhileRevalidateMs?: number;
}

export interface EdgeCacheReadResult<T> {
  readonly value: T;
  readonly status: CacheReadStatus;
  readonly scopedKey: string;
  readonly organizationId: string;
  readonly coalesced: boolean;
  readonly revalidating: boolean;
  readonly latencyMs: number;
}

export interface EdgeCacheStats {
  readonly organizationId?: string;
  readonly entryCount: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly staleHits: number;
  readonly misses: number;
  readonly coalescedReads: number;
  readonly evictions: number;
  readonly invalidations: number;
  readonly hitRate: number;
}

export interface StreamChunkSample {
  readonly chunkIndex: number;
  readonly byteLength: number;
  readonly latencyMs: number;
}

export interface LatencyPercentiles {
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly sampleCount: number;
}

export interface SlaEvaluationResult {
  readonly passed: boolean;
  readonly baselineP95Ms: number;
  readonly optimizedP95Ms: number;
  readonly p95ReductionPercent: number;
  readonly targetReductionPercent: number;
  readonly marginPercent: number;
  readonly evaluatedAt: string;
  readonly summary: string;
}

export type BenchmarkMetadataValue = string | number | boolean;

export interface RecordBenchmarkRunInput {
  readonly organizationId: string;
  readonly endpoint: string;
  readonly baselineLatenciesMs: readonly number[];
  readonly optimizedLatenciesMs: readonly number[];
  readonly streamChunks?: readonly StreamChunkSample[];
  readonly cacheHitRate?: number;
  readonly coalescedRequests?: number;
  readonly targetReductionPercent?: number;
  readonly metadata?: Readonly<Record<string, BenchmarkMetadataValue>>;
}

export interface PerfBenchmarkRunRecord {
  readonly id: string;
  readonly tableName: typeof PERF_BENCHMARK_TABLE;
  readonly organizationId: string;
  readonly endpoint: string;
  readonly baselineMetrics: LatencyPercentiles;
  readonly optimizedMetrics: LatencyPercentiles;
  readonly firstChunkLatencyMs: number;
  readonly avgInterChunkLatencyMs: number;
  readonly totalStreamDurationMs: number;
  readonly streamChunkCount: number;
  readonly cacheHitRate: number;
  readonly coalescedRequests: number;
  readonly sla: SlaEvaluationResult;
  readonly metadata: Readonly<Record<string, BenchmarkMetadataValue>>;
  readonly createdAt: string;
}

export type PerfCloudEventAction = "cache.invalidated" | "benchmark.recorded" | "sla.evaluated";

export interface PerfCloudEventData {
  readonly action: PerfCloudEventAction;
  readonly organizationId: string;
  readonly benchmarkId?: string;
  readonly endpoint?: string;
  readonly invalidatedTags?: readonly string[];
  readonly invalidatedCount?: number;
  readonly slaPassed?: boolean;
  readonly p95ReductionPercent?: number;
  readonly targetReductionPercent?: number;
}

export interface PerfCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof PERF_CLOUDEVENT_SOURCE;
  readonly type: typeof PERF_CLOUDEVENT_TYPE;
  readonly time: string;
  readonly subject: string;
  readonly organizationid: string;
  readonly datacontenttype: "application/json";
  readonly data: PerfCloudEventData;
}

export type PerfCloudEventPublisher = (event: PerfCloudEvent) => void;

export interface ListBenchmarkRunsOptions {
  readonly endpoint?: string;
  readonly limit?: number;
}
