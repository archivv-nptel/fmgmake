import { InMemoryPerfBenchmarkRepository, type PerfBenchmarkRepository } from "./repository";
import {
  DEFAULT_SLA_P95_REDUCTION_TARGET_PERCENT,
  type EdgeCacheConfig,
  type EdgeCacheEntry,
  type EdgeCacheReadOptions,
  type EdgeCacheReadResult,
  type EdgeCacheStats,
  type LatencyPercentiles,
  type ListBenchmarkRunsOptions,
  PERF_BENCHMARK_TABLE,
  PERF_CLOUDEVENT_SOURCE,
  PERF_CLOUDEVENT_TYPE,
  PERF_OWNERSHIP,
  type PerfBenchmarkRunRecord,
  type PerfCloudEvent,
  type PerfCloudEventData,
  type PerfCloudEventPublisher,
  type RecordBenchmarkRunInput,
  type SlaEvaluationResult,
  type StreamChunkSample,
} from "./types";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function assertNonEmptyTenant(organizationId: string): string {
  const normalized = organizationId.trim();
  if (normalized.length === 0) {
    throw new Error("organizationId is required and cannot be empty");
  }
  return normalized;
}

/**
 * Length-prefixed tenant-scoped cache key guarantees zero cross-tenant collisions
 * regardless of colons or delimiters inside organizationId or rawKey.
 */
export function buildTenantScopedCacheKey(organizationId: string, rawKey: string): string {
  const tenant = assertNonEmptyTenant(organizationId);
  const key = rawKey.trim();
  if (key.length === 0) {
    throw new Error("Cache key is required and cannot be empty");
  }
  return `org[${tenant.length}]:${tenant}|key:${key}`;
}

export function computeLatencyPercentiles(samples: readonly number[]): LatencyPercentiles {
  if (samples.length === 0) {
    throw new Error("Latency samples must contain at least one measurement");
  }

  const sorted: number[] = [];
  let sum = 0;
  for (const sample of samples) {
    if (!Number.isFinite(sample) || sample < 0) {
      throw new Error(`Invalid latency measurement: ${String(sample)}. Expected finite non-negative number.`);
    }
    sorted.push(sample);
    sum += sample;
  }

  sorted.sort((a, b) => a - b);

  const percentile = (p: number): number => {
    const rank = Math.ceil((p / 100) * sorted.length) - 1;
    const clampedIndex = Math.min(Math.max(rank, 0), sorted.length - 1);
    return sorted[clampedIndex] ?? 0;
  };

  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[sorted.length - 1] ?? 0;

  return {
    minMs: round2(minMs),
    p50Ms: round2(percentile(50)),
    p95Ms: round2(percentile(95)),
    p99Ms: round2(percentile(99)),
    maxMs: round2(maxMs),
    meanMs: round2(sum / sorted.length),
    sampleCount: sorted.length,
  };
}

export function evaluateP95LatencySla(
  baselineP95Ms: number,
  optimizedP95Ms: number,
  targetReductionPercent: number = DEFAULT_SLA_P95_REDUCTION_TARGET_PERCENT,
  evaluatedAt: string = new Date().toISOString()
): SlaEvaluationResult {
  if (!Number.isFinite(baselineP95Ms) || baselineP95Ms <= 0) {
    throw new Error("baselineP95Ms must be a finite number greater than 0");
  }
  if (!Number.isFinite(optimizedP95Ms) || optimizedP95Ms < 0) {
    throw new Error("optimizedP95Ms must be a finite non-negative number");
  }
  if (
    !Number.isFinite(targetReductionPercent) ||
    targetReductionPercent <= 0 ||
    targetReductionPercent > 100
  ) {
    throw new Error("targetReductionPercent must be between 0 and 100");
  }

  const rawReduction = ((baselineP95Ms - optimizedP95Ms) / baselineP95Ms) * 100;
  const p95ReductionPercent = round2(rawReduction);
  const marginPercent = round2(p95ReductionPercent - targetReductionPercent);
  const passed = p95ReductionPercent >= targetReductionPercent;

  const summary = passed
    ? `SLA met: P95 latency reduced by ${p95ReductionPercent}% (${baselineP95Ms}ms -> ${optimizedP95Ms}ms), meeting >=${targetReductionPercent}% target.`
    : `SLA missed: P95 latency reduced by ${p95ReductionPercent}% (${baselineP95Ms}ms -> ${optimizedP95Ms}ms), below ${targetReductionPercent}% target.`;

  return {
    passed,
    baselineP95Ms: round2(baselineP95Ms),
    optimizedP95Ms: round2(optimizedP95Ms),
    p95ReductionPercent,
    targetReductionPercent: round2(targetReductionPercent),
    marginPercent,
    evaluatedAt,
    summary,
  };
}

interface SingleflightResult<T> {
  readonly value: T;
  readonly coalesced: boolean;
}

export class SingleflightCoalescer {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  public async execute<T>(scopedKey: string, loader: () => Promise<T>): Promise<SingleflightResult<T>> {
    const existing = this.inFlight.get(scopedKey);
    if (existing !== undefined) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- singleflight map stores heterogeneous Promises keyed by caller type
      const value = (await existing) as T;
      return { value, coalesced: true };
    }

    const pending = Promise.resolve().then(loader);
    this.inFlight.set(scopedKey, pending);

    try {
      const value = await pending;
      return { value, coalesced: false };
    } finally {
      if (this.inFlight.get(scopedKey) === pending) {
        this.inFlight.delete(scopedKey);
      }
    }
  }

  public isInFlight(scopedKey: string): boolean {
    return this.inFlight.has(scopedKey);
  }

  public getActiveCount(): number {
    return this.inFlight.size;
  }
}

interface TenantCounters {
  hits: number;
  staleHits: number;
  misses: number;
  coalescedReads: number;
  evictions: number;
  invalidations: number;
}

function createCounters(): TenantCounters {
  return {
    hits: 0,
    staleHits: 0,
    misses: 0,
    coalescedReads: 0,
    evictions: 0,
    invalidations: 0,
  };
}

export class AdaptiveEdgeCache {
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly defaultStaleWhileRevalidateMs: number;
  private readonly clock: () => number;
  private readonly entries = new Map<string, EdgeCacheEntry>();
  private readonly tagIndexByOrg = new Map<string, Map<string, Set<string>>>();
  private readonly countersByOrg = new Map<string, TenantCounters>();
  private readonly globalCounters: TenantCounters = createCounters();
  private readonly coalescer = new SingleflightCoalescer();

  public constructor(config?: Partial<EdgeCacheConfig>) {
    this.maxEntries = Math.max(1, Math.floor(config?.maxEntries ?? 256));
    this.defaultTtlMs = Math.max(1, Math.floor(config?.defaultTtlMs ?? 30_000));
    this.defaultStaleWhileRevalidateMs = Math.max(
      0,
      Math.floor(config?.defaultStaleWhileRevalidateMs ?? 60_000)
    );
    this.clock = config?.clock ?? (() => Date.now());
  }

  private getTenantCounters(organizationId: string): TenantCounters {
    let counters = this.countersByOrg.get(organizationId);
    if (counters === undefined) {
      counters = createCounters();
      this.countersByOrg.set(organizationId, counters);
    }
    return counters;
  }

  private touchLru(entry: EdgeCacheEntry, nowMs: number): void {
    entry.lastAccessedAtMs = nowMs;
    entry.hitCount += 1;
    this.entries.delete(entry.scopedKey);
    this.entries.set(entry.scopedKey, entry);
  }

  private detachTags(entry: EdgeCacheEntry): void {
    const orgTags = this.tagIndexByOrg.get(entry.organizationId);
    if (orgTags === undefined) {
      return;
    }
    for (const tag of entry.tags) {
      const keys = orgTags.get(tag);
      if (keys !== undefined) {
        keys.delete(entry.scopedKey);
        if (keys.size === 0) {
          orgTags.delete(tag);
        }
      }
    }
    if (orgTags.size === 0) {
      this.tagIndexByOrg.delete(entry.organizationId);
    }
  }

  private attachTags(entry: EdgeCacheEntry): void {
    if (entry.tags.length === 0) {
      return;
    }
    let orgTags = this.tagIndexByOrg.get(entry.organizationId);
    if (orgTags === undefined) {
      orgTags = new Map<string, Set<string>>();
      this.tagIndexByOrg.set(entry.organizationId, orgTags);
    }
    for (const tag of entry.tags) {
      let keys = orgTags.get(tag);
      if (keys === undefined) {
        keys = new Set<string>();
        orgTags.set(tag, keys);
      }
      keys.add(entry.scopedKey);
    }
  }

  private removeEntry(scopedKey: string): EdgeCacheEntry | undefined {
    const existing = this.entries.get(scopedKey);
    if (existing === undefined) {
      return undefined;
    }
    this.entries.delete(scopedKey);
    this.detachTags(existing);
    return existing;
  }

  private evictIfNeeded(nowMs: number): void {
    if (this.entries.size < this.maxEntries) {
      return;
    }

    // First pass: opportunistically evict expired entries.
    for (const [key, entry] of this.entries.entries()) {
      if (nowMs >= entry.staleUntilMs) {
        this.removeEntry(key);
        this.globalCounters.evictions += 1;
        this.getTenantCounters(entry.organizationId).evictions += 1;
        if (this.entries.size < this.maxEntries) {
          return;
        }
      }
    }

    // Second pass: evict stale entries before fresh entries.
    for (const [key, entry] of this.entries.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.removeEntry(key);
        this.globalCounters.evictions += 1;
        this.getTenantCounters(entry.organizationId).evictions += 1;
        if (this.entries.size < this.maxEntries) {
          return;
        }
      }
    }

    // Third pass: strict LRU eviction (oldest insertion order in Map).
    const oldestKey = this.entries.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = this.removeEntry(oldestKey);
      if (evicted !== undefined) {
        this.globalCounters.evictions += 1;
        this.getTenantCounters(evicted.organizationId).evictions += 1;
      }
    }
  }

  private storeEntry(
    organizationId: string,
    rawKey: string,
    scopedKey: string,
    value: unknown,
    tags: readonly string[],
    ttlMs: number,
    swrMs: number
  ): void {
    const nowMs = this.clock();
    const existing = this.entries.get(scopedKey);
    if (existing !== undefined) {
      this.removeEntry(scopedKey);
    } else {
      this.evictIfNeeded(nowMs);
    }

    const normalizedTags = Array.from(new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0)));

    const entry: EdgeCacheEntry<T> = {
      scopedKey,
      rawKey,
      organizationId,
      value,
      tags: normalizedTags,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      staleUntilMs: nowMs + ttlMs + swrMs,
      lastAccessedAtMs: nowMs,
      hitCount: 0,
    };

    this.entries.set(scopedKey, entry);
    this.attachTags(entry);
  }

  public async readThrough<T>(
    options: EdgeCacheReadOptions,
    loader: () => Promise<T>
  ): Promise<EdgeCacheReadResult<T>> {
    const startedMs = this.clock();
    const organizationId = assertNonEmptyTenant(options.organizationId);
    const scopedKey = buildTenantScopedCacheKey(organizationId, options.key);
    const ttlMs = Math.max(1, Math.floor(options.ttlMs ?? this.defaultTtlMs));
    const swrMs = Math.max(
      0,
      Math.floor(options.staleWhileRevalidateMs ?? this.defaultStaleWhileRevalidateMs)
    );
    const tags = options.tags ?? [];
    const tenantCounters = this.getTenantCounters(organizationId);
    const nowMs = this.clock();

    const cached = this.entries.get(scopedKey);
    if (cached !== undefined && cached.organizationId === organizationId) {
      if (nowMs < cached.expiresAtMs) {
        this.touchLru(cached, nowMs);
        this.globalCounters.hits += 1;
        tenantCounters.hits += 1;
        return {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- cache map stores heterogeneous values keyed by caller type
          value: cached.value as T,
          status: "HIT",
          scopedKey,
          organizationId,
          coalesced: false,
          revalidating: false,
          latencyMs: Math.max(0, this.clock() - startedMs),
        };
      }

      if (nowMs < cached.staleUntilMs) {
        this.touchLru(cached, nowMs);
        this.globalCounters.staleHits += 1;
        tenantCounters.staleHits += 1;

        const revalidateKey = `swr:${scopedKey}`;
        void this.coalescer
          .execute(revalidateKey, async () => {
            const refreshed = await loader();
            this.storeEntry(organizationId, options.key, scopedKey, refreshed, tags, ttlMs, swrMs);
            return refreshed;
          })
          .catch(() => undefined);

        return {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- cache map stores heterogeneous values keyed by caller type
          value: cached.value as T,
          status: "STALE",
          scopedKey,
          organizationId,
          coalesced: false,
          revalidating: true,
          latencyMs: Math.max(0, this.clock() - startedMs),
        };
      }

      this.removeEntry(scopedKey);
    }

    const flight = await this.coalescer.execute(scopedKey, async () => {
      const freshValue = await loader();
      this.storeEntry(organizationId, options.key, scopedKey, freshValue, tags, ttlMs, swrMs);
      return freshValue;
    });

    if (flight.coalesced) {
      this.globalCounters.coalescedReads += 1;
      tenantCounters.coalescedReads += 1;
    } else {
      this.globalCounters.misses += 1;
      tenantCounters.misses += 1;
    }

    return {
      value: flight.value,
      status: flight.coalesced ? "COALESCED" : "MISS",
      scopedKey,
      organizationId,
      coalesced: flight.coalesced,
      revalidating: false,
      latencyMs: Math.max(0, this.clock() - startedMs),
    };
  }

  public invalidateByTags(organizationId: string, tags: readonly string[]): number {
    const tenant = assertNonEmptyTenant(organizationId);
    const orgTags = this.tagIndexByOrg.get(tenant);
    if (orgTags === undefined) {
      return 0;
    }

    const keysToRemove = new Set<string>();
    for (const rawTag of tags) {
      const tag = rawTag.trim();
      if (tag.length === 0) {
        continue;
      }
      const taggedKeys = orgTags.get(tag);
      if (taggedKeys !== undefined) {
        for (const scopedKey of taggedKeys) {
          keysToRemove.add(scopedKey);
        }
      }
    }

    let removedCount = 0;
    for (const scopedKey of keysToRemove) {
      const removed = this.removeEntry(scopedKey);
      if (removed !== undefined) {
        removedCount += 1;
      }
    }

    if (removedCount > 0) {
      this.globalCounters.invalidations += removedCount;
      this.getTenantCounters(tenant).invalidations += removedCount;
    }

    return removedCount;
  }

  public invalidateKey(organizationId: string, key: string): boolean {
    const tenant = assertNonEmptyTenant(organizationId);
    const scopedKey = buildTenantScopedCacheKey(tenant, key);
    const removed = this.removeEntry(scopedKey);
    if (removed !== undefined) {
      this.globalCounters.invalidations += 1;
      this.getTenantCounters(tenant).invalidations += 1;
      return true;
    }
    return false;
  }

  public getStats(organizationId?: string): EdgeCacheStats {
    if (organizationId === undefined) {
      const totalReads =
        this.globalCounters.hits +
        this.globalCounters.staleHits +
        this.globalCounters.misses +
        this.globalCounters.coalescedReads;
      const effectiveHits =
        this.globalCounters.hits + this.globalCounters.staleHits + this.globalCounters.coalescedReads;

      return {
        entryCount: this.entries.size,
        maxEntries: this.maxEntries,
        hits: this.globalCounters.hits,
        staleHits: this.globalCounters.staleHits,
        misses: this.globalCounters.misses,
        coalescedReads: this.globalCounters.coalescedReads,
        evictions: this.globalCounters.evictions,
        invalidations: this.globalCounters.invalidations,
        hitRate: totalReads === 0 ? 0 : round2(effectiveHits / totalReads),
      };
    }

    const tenant = assertNonEmptyTenant(organizationId);
    const counters = this.countersByOrg.get(tenant) ?? createCounters();
    let tenantEntries = 0;
    for (const entry of this.entries.values()) {
      if (entry.organizationId === tenant) {
        tenantEntries += 1;
      }
    }

    const totalReads = counters.hits + counters.staleHits + counters.misses + counters.coalescedReads;
    const effectiveHits = counters.hits + counters.staleHits + counters.coalescedReads;

    return {
      organizationId: tenant,
      entryCount: tenantEntries,
      maxEntries: this.maxEntries,
      hits: counters.hits,
      staleHits: counters.staleHits,
      misses: counters.misses,
      coalescedReads: counters.coalescedReads,
      evictions: counters.evictions,
      invalidations: counters.invalidations,
      hitRate: totalReads === 0 ? 0 : round2(effectiveHits / totalReads),
    };
  }

  public clear(organizationId?: string): void {
    if (organizationId === undefined) {
      this.entries.clear();
      this.tagIndexByOrg.clear();
      this.countersByOrg.clear();
      this.globalCounters.hits = 0;
      this.globalCounters.staleHits = 0;
      this.globalCounters.misses = 0;
      this.globalCounters.coalescedReads = 0;
      this.globalCounters.evictions = 0;
      this.globalCounters.invalidations = 0;
      return;
    }

    const tenant = assertNonEmptyTenant(organizationId);
    for (const [scopedKey, entry] of this.entries.entries()) {
      if (entry.organizationId === tenant) {
        this.removeEntry(scopedKey);
      }
    }
    this.tagIndexByOrg.delete(tenant);
    this.countersByOrg.delete(tenant);
  }
}

export interface EdgePerfOptimizationServiceOptions {
  readonly cacheConfig?: Partial<EdgeCacheConfig>;
  readonly repository?: PerfBenchmarkRepository;
  readonly eventPublisher?: PerfCloudEventPublisher;
  readonly clock?: () => number;
}

export class EdgePerfOptimizationService {
  private readonly cache: AdaptiveEdgeCache;
  private readonly repository: PerfBenchmarkRepository;
  private readonly eventPublisher?: PerfCloudEventPublisher;
  private readonly clock: () => number;
  private readonly emittedEvents: PerfCloudEvent[] = [];
  private sequence = 0;

  public constructor(options?: EdgePerfOptimizationServiceOptions) {
    this.clock = options?.clock ?? (() => Date.now());
    this.cache = new AdaptiveEdgeCache({
      ...options?.cacheConfig,
      clock: options?.cacheConfig?.clock ?? this.clock,
    });
    this.repository = options?.repository ?? new InMemoryPerfBenchmarkRepository();
    this.eventPublisher = options?.eventPublisher;
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${this.clock()}_${this.sequence}`;
  }

  private emitEvent(organizationId: string, subject: string, data: PerfCloudEventData): PerfCloudEvent {
    const event: PerfCloudEvent = {
      specversion: "1.0",
      id: this.nextId("evt_perf"),
      source: PERF_CLOUDEVENT_SOURCE,
      type: PERF_CLOUDEVENT_TYPE,
      time: new Date(this.clock()).toISOString(),
      subject,
      organizationid: organizationId,
      datacontenttype: "application/json",
      data,
    };

    this.emittedEvents.push(event);
    if (this.eventPublisher !== undefined) {
      this.eventPublisher(event);
    }
    return event;
  }

  public async readCached<T>(
    options: EdgeCacheReadOptions,
    loader: () => Promise<T>
  ): Promise<EdgeCacheReadResult<T>> {
    return this.cache.readThrough(options, loader);
  }

  public invalidateTags(
    organizationId: string,
    tags: readonly string[]
  ): {
    readonly organizationId: string;
    readonly invalidatedCount: number;
    readonly tags: readonly string[];
    readonly event: PerfCloudEvent;
  } {
    const tenant = assertNonEmptyTenant(organizationId);
    const normalizedTags = Array.from(new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0)));
    const invalidatedCount = this.cache.invalidateByTags(tenant, normalizedTags);
    const event = this.emitEvent(tenant, `cache/${tenant}/tags`, {
      action: "cache.invalidated",
      organizationId: tenant,
      invalidatedTags: normalizedTags,
      invalidatedCount,
    });

    return {
      organizationId: tenant,
      invalidatedCount,
      tags: normalizedTags,
      event,
    };
  }

  public invalidateKey(organizationId: string, key: string): boolean {
    return this.cache.invalidateKey(organizationId, key);
  }

  public evaluateSla(
    organizationId: string,
    baselineP95Ms: number,
    optimizedP95Ms: number,
    targetReductionPercent: number = DEFAULT_SLA_P95_REDUCTION_TARGET_PERCENT
  ): {
    readonly evaluation: SlaEvaluationResult;
    readonly event: PerfCloudEvent;
  } {
    const tenant = assertNonEmptyTenant(organizationId);
    const evaluatedAt = new Date(this.clock()).toISOString();
    const evaluation = evaluateP95LatencySla(
      baselineP95Ms,
      optimizedP95Ms,
      targetReductionPercent,
      evaluatedAt
    );

    const event = this.emitEvent(tenant, `sla/${tenant}`, {
      action: "sla.evaluated",
      organizationId: tenant,
      slaPassed: evaluation.passed,
      p95ReductionPercent: evaluation.p95ReductionPercent,
      targetReductionPercent: evaluation.targetReductionPercent,
    });

    return { evaluation, event };
  }

  private summarizeStreamChunks(chunks: readonly StreamChunkSample[] | undefined): {
    readonly firstChunkLatencyMs: number;
    readonly avgInterChunkLatencyMs: number;
    readonly totalStreamDurationMs: number;
    readonly streamChunkCount: number;
  } {
    if (chunks === undefined || chunks.length === 0) {
      return {
        firstChunkLatencyMs: 0,
        avgInterChunkLatencyMs: 0,
        totalStreamDurationMs: 0,
        streamChunkCount: 0,
      };
    }

    const ordered = chunks.toSorted((a, b) => a.chunkIndex - b.chunkIndex);
    for (const chunk of ordered) {
      if (!Number.isFinite(chunk.latencyMs) || chunk.latencyMs < 0) {
        throw new Error(`Invalid stream chunk latency: ${String(chunk.latencyMs)}`);
      }
      if (!Number.isFinite(chunk.byteLength) || chunk.byteLength < 0) {
        throw new Error(`Invalid stream chunk byteLength: ${String(chunk.byteLength)}`);
      }
    }

    const firstChunkLatencyMs = ordered[0]?.latencyMs ?? 0;
    let totalStreamDurationMs = 0;
    let interChunkSum = 0;
    for (let i = 0; i < ordered.length; i += 1) {
      const sample = ordered[i];
      if (sample !== undefined) {
        totalStreamDurationMs += sample.latencyMs;
        if (i > 0) {
          interChunkSum += sample.latencyMs;
        }
      }
    }

    const interChunkCount = Math.max(0, ordered.length - 1);
    const avgInterChunkLatencyMs = interChunkCount === 0 ? 0 : interChunkSum / interChunkCount;

    return {
      firstChunkLatencyMs: round2(firstChunkLatencyMs),
      avgInterChunkLatencyMs: round2(avgInterChunkLatencyMs),
      totalStreamDurationMs: round2(totalStreamDurationMs),
      streamChunkCount: ordered.length,
    };
  }

  public recordBenchmarkRun(input: RecordBenchmarkRunInput): {
    readonly run: PerfBenchmarkRunRecord;
    readonly event: PerfCloudEvent;
  } {
    const organizationId = assertNonEmptyTenant(input.organizationId);
    const endpoint = input.endpoint.trim();
    if (endpoint.length === 0) {
      throw new Error("endpoint is required for benchmark recording");
    }

    const baselineMetrics = computeLatencyPercentiles(input.baselineLatenciesMs);
    const optimizedMetrics = computeLatencyPercentiles(input.optimizedLatenciesMs);
    const createdAt = new Date(this.clock()).toISOString();
    const sla = evaluateP95LatencySla(
      baselineMetrics.p95Ms,
      optimizedMetrics.p95Ms,
      input.targetReductionPercent ?? DEFAULT_SLA_P95_REDUCTION_TARGET_PERCENT,
      createdAt
    );

    const streamSummary = this.summarizeStreamChunks(input.streamChunks);
    const tenantStats = this.cache.getStats(organizationId);
    const cacheHitRate =
      input.cacheHitRate !== undefined
        ? round2(Math.min(1, Math.max(0, input.cacheHitRate)))
        : tenantStats.hitRate;
    const coalescedRequests =
      input.coalescedRequests !== undefined
        ? Math.max(0, Math.floor(input.coalescedRequests))
        : tenantStats.coalescedReads;

    const record: PerfBenchmarkRunRecord = {
      id: this.nextId("bench_f21"),
      tableName: PERF_BENCHMARK_TABLE,
      organizationId,
      endpoint,
      baselineMetrics,
      optimizedMetrics,
      firstChunkLatencyMs: streamSummary.firstChunkLatencyMs,
      avgInterChunkLatencyMs: streamSummary.avgInterChunkLatencyMs,
      totalStreamDurationMs: streamSummary.totalStreamDurationMs,
      streamChunkCount: streamSummary.streamChunkCount,
      cacheHitRate,
      coalescedRequests,
      sla,
      metadata: input.metadata ?? {},
      createdAt,
    };

    const stored = this.repository.insert(record);
    const event = this.emitEvent(organizationId, `benchmark/${organizationId}/${stored.id}`, {
      action: "benchmark.recorded",
      organizationId,
      benchmarkId: stored.id,
      endpoint: stored.endpoint,
      slaPassed: stored.sla.passed,
      p95ReductionPercent: stored.sla.p95ReductionPercent,
      targetReductionPercent: stored.sla.targetReductionPercent,
    });

    return { run: stored, event };
  }

  public listBenchmarkRuns(
    organizationId: string,
    options?: ListBenchmarkRunsOptions
  ): PerfBenchmarkRunRecord[] {
    return this.repository.listByOrganization(organizationId, options);
  }

  public getBenchmarkRun(organizationId: string, id: string): PerfBenchmarkRunRecord | undefined {
    return this.repository.findById(organizationId, id);
  }

  public getLatestBenchmarkRun(
    organizationId: string,
    endpoint?: string
  ): PerfBenchmarkRunRecord | undefined {
    return this.repository.getLatestByOrganization(organizationId, endpoint);
  }

  public getCacheStats(organizationId?: string): EdgeCacheStats {
    return this.cache.getStats(organizationId);
  }

  public getEmittedEvents(organizationId?: string): PerfCloudEvent[] {
    if (organizationId === undefined) {
      return [...this.emittedEvents];
    }
    const tenant = assertNonEmptyTenant(organizationId);
    return this.emittedEvents.filter((event) => event.organizationid === tenant);
  }

  public getOwnershipMetadata(): typeof PERF_OWNERSHIP {
    return PERF_OWNERSHIP;
  }
}
