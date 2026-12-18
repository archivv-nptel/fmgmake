import { describe, expect, test } from "vitest";
import {
  InMemoryCloudEventSink,
  InMemoryQuantizedAnnBackend,
  InMemorySyncCheckpointStore,
  R24HybridSearchAdapter,
  computeBm25Scores,
  computeReciprocalRankFusion,
  cosineSimilarity,
  quantizeVectorInt8,
} from "../../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_adapter";
import {
  CLOUD_EVENT_TYPE,
  SLA_P95_BUDGET_MS,
  SYNC_CHECKPOINT_TABLE,
  type SearchDocument,
} from "../../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_schema";
import {
  type AuthContext,
  LatencyTracker,
  R24HybridSearchService,
} from "../../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_service";

const AUTH_ALPHA: AuthContext = {
  actorId: "actor-1",
  tenantId: "tenant-alpha",
  roles: ["search:admin"],
  allowedTenants: ["tenant-alpha"],
};

function sampleDocuments(): readonly SearchDocument[] {
  return [
    {
      id: "doc-lex-top",
      tenantId: "tenant-alpha",
      indexName: "docs",
      title: "Meilisearch BM25 Lexical Index",
      body: "Fast BM25 lexical tokenization and inverted index scoring for exact keyword matches.",
      tags: ["bm25", "lexical"],
      embedding: [0.2, 0.9, 0.1, 0.1],
      updatedAt: "2026-12-17T00:00:00.000Z",
    },
    {
      id: "doc-hybrid-star",
      tenantId: "tenant-alpha",
      indexName: "docs",
      title: "Hybrid BM25 and Quantized Vector Search",
      body: "Reciprocal rank fusion merges BM25 lexical scores with quantized cosine ANN vector retrieval.",
      tags: ["hybrid", "rrf", "vector"],
      embedding: [0.95, 0.25, 0.1, 0.05],
      updatedAt: "2026-12-17T00:00:00.000Z",
    },
    {
      id: "doc-vec-only",
      tenantId: "tenant-alpha",
      indexName: "docs",
      title: "Dense Semantic Embeddings",
      body: "High-dimensional neural representations capture conceptual similarity across documents.",
      tags: ["embeddings", "ann"],
      embedding: [0.98, 0.15, 0.05, 0.02],
      updatedAt: "2026-12-17T00:00:00.000Z",
    },
  ];
}

describe("R22-F14 BM25, quantized ANN cosine, RRF fusion, and SES-2 fallback", () => {
  test("quantizeVectorInt8 scales vectors to [-127, 127] and preserves cosine direction", () => {
    const qA = quantizeVectorInt8([0.9, 0.1, 0.0, -0.45]);
    const qB = quantizeVectorInt8([0.92, 0.12, 0.01, -0.44]);
    expect(qA).toHaveLength(4);
    expect(qA[0]).toBe(127);
    expect(cosineSimilarity(qA, qB)).toBeGreaterThan(0.99);
  });

  test("computeBm25Scores ranks stronger lexical matches ahead of weaker ones", () => {
    const docs = sampleDocuments();
    const lexical = computeBm25Scores("BM25 lexical", docs);
    expect(lexical).toHaveLength(2);
    expect(lexical[0]?.document.id).toBe("doc-lex-top");
    expect(lexical[0]?.rank).toBe(1);
    expect(lexical[1]?.document.id).toBe("doc-hybrid-star");
    expect(lexical[1]?.rank).toBe(2);
  });

  test("computeReciprocalRankFusion applies exact 1 / (k + rank) scoring across channels", () => {
    const docs = sampleDocuments();
    const docA = docs[0];
    const docB = docs[1];
    expect(docA).toBeDefined();
    expect(docB).toBeDefined();
    if (docA === undefined || docB === undefined) {
      return;
    }

    const fused = computeReciprocalRankFusion({
      lexicalHits: [
        { document: docA, bm25Score: 4.5, rank: 1, matchedTerms: ["bm25"] },
        { document: docB, bm25Score: 3.1, rank: 2, matchedTerms: ["bm25"] },
      ],
      vectorHits: [
        { document: docB, vectorScore: 0.96, rank: 1 },
        { document: docA, vectorScore: 0.42, rank: 3 },
      ],
      rrfK: 60,
      topK: 5,
    });

    expect(fused).toHaveLength(2);
    // docB: 1/(60+2) + 1/(60+1) = 1/62 + 1/61
    // docA: 1/(60+1) + 1/(60+3) = 1/61 + 1/63
    expect(fused[0]?.documentId).toBe(docB.id);
    expect(fused[0]?.rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 6);
    expect(fused[1]?.documentId).toBe(docA.id);
    expect(fused[1]?.rrfScore).toBeCloseTo(1 / 61 + 1 / 63, 6);
  });

  test("hybrid search updates sync checkpoints, emits SES-3 CloudEvent, and meets <45ms P95 SLA", async () => {
    const vectorBackend = new InMemoryQuantizedAnnBackend();
    const checkpointStore = new InMemorySyncCheckpointStore();
    const cloudEventSink = new InMemoryCloudEventSink();
    const adapter = new R24HybridSearchAdapter({
      vectorBackend,
      checkpointStore,
      cloudEventSink,
    });
    const service = new R24HybridSearchService(adapter, new LatencyTracker());

    const checkpoint = service.upsertDocuments(AUTH_ALPHA, {
      action: "upsert",
      tenantId: "tenant-alpha",
      indexName: "docs",
      documents: sampleDocuments(),
      sequenceNumber: 7,
    });

    expect(checkpoint.table).toBe(SYNC_CHECKPOINT_TABLE);
    expect(checkpoint.lastSyncedSequence).toBe(7);
    expect(checkpoint.documentCount).toBe(3);
    expect(checkpoint.vectorDimension).toBe(4);

    const response = await service.search(AUTH_ALPHA, {
      tenantId: "tenant-alpha",
      indexName: "docs",
      query: "BM25 hybrid vector",
      queryVector: [0.95, 0.25, 0.1, 0.05],
      topK: 3,
    });

    expect(response.mode).toBe("hybrid");
    expect(response.degraded).toBe(false);
    expect(response.vectorBackendStatus).toBe("healthy");
    expect(response.hits).toHaveLength(3);
    expect(response.hits[0]?.documentId).toBe("doc-hybrid-star");
    expect(response.sla.p95BudgetMs).toBe(SLA_P95_BUDGET_MS);
    expect(response.sla.withinSla).toBe(true);
    expect(response.checkpoint?.table).toBe(SYNC_CHECKPOINT_TABLE);
    expect(response.cloudEvent.type).toBe(CLOUD_EVENT_TYPE);
    expect(cloudEventSink.listEvents()).toHaveLength(1);
  });

  test("SES-2 degrades gracefully to lexical_only and cached_fallback when vector backend fails", async () => {
    const vectorBackend = new InMemoryQuantizedAnnBackend();
    const cloudEventSink = new InMemoryCloudEventSink();
    const adapter = new R24HybridSearchAdapter({
      vectorBackend,
      cloudEventSink,
    });
    const service = new R24HybridSearchService(adapter, new LatencyTracker());

    service.upsertDocuments(AUTH_ALPHA, {
      action: "upsert",
      tenantId: "tenant-alpha",
      indexName: "docs",
      documents: sampleDocuments(),
    });

    // Warm cache with a semantic-only query that has zero lexical overlap but strong vector match.
    const warm = await service.search(AUTH_ALPHA, {
      tenantId: "tenant-alpha",
      indexName: "docs",
      query: "zxqv unseen qwertz plmokn",
      queryVector: [0.98, 0.15, 0.05, 0.02],
      topK: 2,
    });
    expect(warm.mode).toBe("hybrid");
    expect(warm.hits).toHaveLength(2);

    // Simulate vector backend outage.
    vectorBackend.setAvailable(false, "ANN cluster timeout");

    // Case 1: Lexical match exists -> lexical_only degraded fallback.
    const lexicalFallback = await service.search(AUTH_ALPHA, {
      tenantId: "tenant-alpha",
      indexName: "docs",
      query: "BM25 lexical",
      queryVector: [0.95, 0.25, 0.1, 0.05],
      topK: 3,
    });
    expect(lexicalFallback.mode).toBe("lexical_only");
    expect(lexicalFallback.degraded).toBe(true);
    expect(lexicalFallback.vectorBackendStatus).toBe("unavailable");
    expect(lexicalFallback.fallbackReason).toBe("ANN cluster timeout");
    expect(lexicalFallback.hits).toHaveLength(2);
    expect(lexicalFallback.cloudEvent.data.degraded).toBe(true);

    // Case 2: No lexical match for cached semantic query -> cached_fallback.
    const cachedFallback = await service.search(AUTH_ALPHA, {
      tenantId: "tenant-alpha",
      indexName: "docs",
      query: "zxqv unseen qwertz plmokn",
      queryVector: [0.98, 0.15, 0.05, 0.02],
      topK: 2,
      allowCachedFallback: true,
    });
    expect(cachedFallback.mode).toBe("cached_fallback");
    expect(cachedFallback.degraded).toBe(true);
    expect(cachedFallback.hits).toHaveLength(2);
    expect(cloudEventSink.listEvents()).toHaveLength(3);
  });
});
