import {
  R24HybridSearchAdapter,
  type VectorScoredDoc,
  computeReciprocalRankFusion,
} from "./r24_hybrid_lexical_vector_search_adapter_adapter";
import {
  ARCH_PATTERN,
  type AdapterStatusResponse,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_VERSION,
  DEFAULT_RRF_K,
  DEFAULT_TOP_K,
  FEATURE_ID,
  FEATURE_NAME,
  type HybridSearchHit,
  type HybridSearchRequest,
  type HybridSearchResponse,
  OWNER_CODE,
  SLA_P95_BUDGET_MS,
  SYNC_CHECKPOINT_TABLE,
  type SearchMode,
  type SearchSyncCheckpoint,
  type SlaTelemetry,
  TIER_CODE,
  type UpsertIndexRequest,
  type VectorBackendStatus,
  createHybridSearchCloudEvent,
} from "./r24_hybrid_lexical_vector_search_adapter_schema";

export interface AuthContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly allowedTenants: readonly string[];
}

export class TenantAuthorizationError extends Error {
  public readonly statusCode = 403 as const;
  public readonly code = "FORBIDDEN_TENANT_IDOR" as const;
  public readonly requestedTenantId: string;
  public readonly actorTenantId: string;

  public constructor(actorTenantId: string, requestedTenantId: string) {
    super(
      `ReBAC tenant isolation denied: actor tenant '${actorTenantId}' cannot access tenant '${requestedTenantId}'.`
    );
    this.name = "TenantAuthorizationError";
    this.actorTenantId = actorTenantId;
    this.requestedTenantId = requestedTenantId;
  }
}

export class LatencyTracker {
  private readonly samples: number[] = [];
  private readonly maxSamples: number;

  public constructor(maxSamples: number = 500) {
    this.maxSamples = maxSamples;
  }

  public record(latencyMs: number): SlaTelemetry {
    const clamped = Math.max(0, Number(latencyMs.toFixed(3)));
    this.samples.push(clamped);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
    return this.snapshot(clamped);
  }

  public snapshot(latestLatencyMs: number = 0): SlaTelemetry {
    if (this.samples.length === 0) {
      return {
        latencyMs: latestLatencyMs,
        p95LatencyMs: 0,
        p95BudgetMs: SLA_P95_BUDGET_MS,
        withinSla: true,
        sampleCount: 0,
      };
    }
    const sorted = this.samples.toSorted((a, b) => a - b);
    const p95Index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
    const p95LatencyMs = sorted[p95Index] ?? 0;
    return {
      latencyMs: latestLatencyMs,
      p95LatencyMs,
      p95BudgetMs: SLA_P95_BUDGET_MS,
      withinSla: p95LatencyMs < SLA_P95_BUDGET_MS,
      sampleCount: sorted.length,
    };
  }
}

export class R24HybridSearchService {
  private readonly adapter: R24HybridSearchAdapter;
  private readonly latencyTracker: LatencyTracker;
  private eventCounter = 0;

  public constructor(adapter?: R24HybridSearchAdapter, latencyTracker?: LatencyTracker) {
    this.adapter = adapter ?? new R24HybridSearchAdapter();
    this.latencyTracker = latencyTracker ?? new LatencyTracker();
  }

  public getAdapter(): R24HybridSearchAdapter {
    return this.adapter;
  }

  public assertTenantAccess(auth: AuthContext, targetTenantId: string): void {
    const normalizedTarget = targetTenantId.trim();
    if (normalizedTarget.length === 0) {
      throw new TenantAuthorizationError(auth.tenantId, targetTenantId);
    }
    const hasPrimaryMatch = auth.tenantId === normalizedTarget;
    const hasExplicitGrant = auth.allowedTenants.includes(normalizedTarget);
    if (!hasPrimaryMatch && !hasExplicitGrant) {
      throw new TenantAuthorizationError(auth.tenantId, normalizedTarget);
    }
  }

  public upsertDocuments(auth: AuthContext, request: UpsertIndexRequest): SearchSyncCheckpoint {
    this.assertTenantAccess(auth, request.tenantId);

    for (const doc of request.documents) {
      if (doc.tenantId !== request.tenantId) {
        throw new TenantAuthorizationError(request.tenantId, doc.tenantId);
      }
    }

    return this.adapter.upsertDocuments(
      request.tenantId,
      request.indexName,
      request.documents,
      request.sequenceNumber
    );
  }

  public async search(auth: AuthContext, request: HybridSearchRequest): Promise<HybridSearchResponse> {
    this.assertTenantAccess(auth, request.tenantId);

    const startedAt = performance.now();
    const topK = request.topK ?? DEFAULT_TOP_K;
    const rrfK = request.rrfK ?? DEFAULT_RRF_K;
    const lexicalWeight = request.lexicalWeight ?? 1;
    const vectorWeight = request.vectorWeight ?? 1;
    const allowCachedFallback = request.allowCachedFallback ?? true;

    const candidateLimit = Math.max(topK * 3, topK);
    const lexicalHits = this.adapter.lexicalSearch(
      request.tenantId,
      request.indexName,
      request.query,
      candidateLimit,
      request.filters
    );

    let vectorHits: readonly VectorScoredDoc[] = [];
    let mode: SearchMode = "lexical_only";
    let degraded = false;
    let fallbackReason: string | null = null;
    let vectorBackendStatus: VectorBackendStatus = this.adapter.isVectorBackendAvailable()
      ? "healthy"
      : "unavailable";

    if (request.queryVector !== undefined && request.queryVector.length > 0) {
      try {
        vectorHits = await this.adapter.vectorSearch(
          request.tenantId,
          request.indexName,
          request.queryVector,
          candidateLimit,
          request.filters
        );
        mode = "hybrid";
        vectorBackendStatus = "healthy";
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Vector backend unavailable";
        degraded = true;
        fallbackReason = message;
        vectorBackendStatus = "unavailable";
        mode = "lexical_only";
      }
    }

    let finalHits: readonly HybridSearchHit[] = computeReciprocalRankFusion({
      lexicalHits,
      vectorHits,
      rrfK,
      lexicalWeight,
      vectorWeight: degraded ? 0 : vectorWeight,
      topK,
    });

    if (degraded && finalHits.length === 0 && allowCachedFallback) {
      const cached = this.adapter.getCachedHits(request.tenantId, request.indexName, request.query);
      if (cached !== null && cached.length > 0) {
        finalHits = cached.slice(0, topK);
        mode = "cached_fallback";
      }
    } else if (!degraded && finalHits.length > 0) {
      this.adapter.setCachedHits(request.tenantId, request.indexName, request.query, finalHits);
    }

    const elapsedMs = performance.now() - startedAt;
    const sla = this.latencyTracker.record(elapsedMs);
    const correlationId = request.correlationId ?? `corr_${request.tenantId}_${Date.now()}`;

    this.eventCounter += 1;
    const cloudEvent = createHybridSearchCloudEvent({
      eventId: `evt_${FEATURE_ID.toLowerCase()}_${this.eventCounter}`,
      timestamp: new Date().toISOString(),
      data: {
        featureId: FEATURE_ID,
        contractId: CONTRACT_ID,
        contractVersion: CONTRACT_VERSION,
        tenantId: request.tenantId,
        indexName: request.indexName,
        mode,
        degraded,
        fallbackReason,
        hitCount: finalHits.length,
        latencyMs: sla.latencyMs,
        p95LatencyMs: sla.p95LatencyMs,
        withinSla: sla.withinSla,
        correlationId,
      },
    });
    this.adapter.emitCloudEvent(cloudEvent);

    const checkpoint = this.adapter.getCheckpoint(request.tenantId, request.indexName);

    const uniqueCandidateIds = new Set<string>();
    for (const lex of lexicalHits) {
      uniqueCandidateIds.add(lex.document.id);
    }
    for (const vec of vectorHits) {
      uniqueCandidateIds.add(vec.document.id);
    }

    return {
      contractId: CONTRACT_ID,
      contractVersion: CONTRACT_VERSION,
      featureId: FEATURE_ID,
      tenantId: request.tenantId,
      indexName: request.indexName,
      mode,
      degraded,
      fallbackReason,
      vectorBackendStatus,
      hits: finalHits,
      totalCandidates: Math.max(uniqueCandidateIds.size, finalHits.length),
      sla,
      checkpoint,
      cloudEvent,
    };
  }

  public getStatus(auth: AuthContext, tenantId: string, indexName?: string): AdapterStatusResponse {
    this.assertTenantAccess(auth, tenantId);

    const checkpoints =
      indexName !== undefined && indexName.trim().length > 0
        ? (() => {
            const single = this.adapter.getCheckpoint(tenantId, indexName.trim());
            return single !== null ? [single] : [];
          })()
        : this.adapter.listCheckpoints(tenantId);

    return {
      contractId: CONTRACT_ID,
      contractVersion: CONTRACT_VERSION,
      featureId: FEATURE_ID,
      featureName: FEATURE_NAME,
      owner: OWNER_CODE,
      tier: TIER_CODE,
      architecturePattern: ARCH_PATTERN,
      checkpointTable: SYNC_CHECKPOINT_TABLE,
      cloudEventType: CLOUD_EVENT_TYPE,
      tenantId,
      vectorBackendStatus: this.adapter.isVectorBackendAvailable() ? "healthy" : "unavailable",
      sla: this.latencyTracker.snapshot(),
      checkpoints,
    };
  }
}
