import { describe, expect, test } from "vitest";
import {
  ARCH_PATTERN,
  CLOUD_EVENT_SPEC_VERSION,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_VERSION,
  FEATURE_ID,
  OWNER_CODE,
  SLA_P95_BUDGET_MS,
  SYNC_CHECKPOINT_TABLE,
  TIER_CODE,
  createHybridSearchCloudEvent,
  validateHybridSearchRequest,
  validateSearchDocument,
  validateUpsertIndexRequest,
} from "../../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_schema";
import * as routeModule from "../route";

describe("R22-F14 schema, contract metadata, and App Router exports", () => {
  test("route module exports strictly GET and POST", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("contract metadata constants match Issue #7 specification", () => {
    expect(FEATURE_ID).toBe("R22-F14");
    expect(CONTRACT_ID).toBe("OWN-07");
    expect(CONTRACT_VERSION).toBe("contracts.search.hybrid.http.v1");
    expect(CLOUD_EVENT_TYPE).toBe("com.meridian.r22.r24_hybrid_lexical_vector_search_adapter.v1");
    expect(SYNC_CHECKPOINT_TABLE).toBe("fmgmake_search_sync_checkpoints_f14");
    expect(OWNER_CODE).toBe("R24");
    expect(TIER_CODE).toBe("Pro L1");
    expect(ARCH_PATTERN).toBe("THIN-ADAPTER");
    expect(SLA_P95_BUDGET_MS).toBe(45);
  });

  test("validateHybridSearchRequest accepts valid hybrid query payloads", () => {
    const result = validateHybridSearchRequest({
      tenantId: "tenant-alpha",
      indexName: "knowledge-base",
      query: "hybrid lexical vector search",
      queryVector: [0.12, -0.45, 0.88, 0.31],
      topK: 5,
      rrfK: 60,
      lexicalWeight: 1,
      vectorWeight: 1,
      filters: { tag: "rag" },
      allowCachedFallback: true,
      correlationId: "corr-101",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.tenantId).toBe("tenant-alpha");
      expect(result.value.topK).toBe(5);
      expect(result.value.queryVector).toHaveLength(4);
    }
  });

  test("validateHybridSearchRequest rejects invalid vector, topK, and missing fields", () => {
    const result = validateHybridSearchRequest({
      tenantId: "",
      indexName: "kb",
      query: "   ",
      queryVector: [0.5, Number.NaN],
      topK: 500,
      rrfK: 0,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThanOrEqual(4);
    }
  });

  test("validateSearchDocument and validateUpsertIndexRequest validate document batches", () => {
    const docResult = validateSearchDocument({
      id: "doc-1",
      tenantId: "tenant-alpha",
      indexName: "kb",
      title: "BM25 + ANN Guide",
      body: "Combining lexical BM25 with quantized cosine ANN via RRF.",
      tags: ["search", "rag"],
      embedding: [0.2, 0.8, 0.1],
    });
    expect(docResult.ok).toBe(true);

    const upsertResult = validateUpsertIndexRequest({
      action: "upsert",
      tenantId: "tenant-alpha",
      indexName: "kb",
      sequenceNumber: 12,
      documents: [
        {
          id: "doc-1",
          tenantId: "tenant-alpha",
          indexName: "kb",
          title: "BM25 + ANN Guide",
          body: "Combining lexical BM25 with quantized cosine ANN via RRF.",
          tags: ["search", "rag"],
          embedding: [0.2, 0.8, 0.1],
        },
      ],
    });

    expect(upsertResult.ok).toBe(true);
    if (upsertResult.ok) {
      expect(upsertResult.value.documents).toHaveLength(1);
      expect(upsertResult.value.sequenceNumber).toBe(12);
    }
  });

  test("createHybridSearchCloudEvent produces a compliant SES-3 CloudEvent envelope", () => {
    const event = createHybridSearchCloudEvent({
      eventId: "evt_r22-f14_1",
      timestamp: "2026-12-17T18:00:00.000Z",
      data: {
        featureId: FEATURE_ID,
        contractId: CONTRACT_ID,
        contractVersion: CONTRACT_VERSION,
        tenantId: "tenant-alpha",
        indexName: "kb",
        mode: "hybrid",
        degraded: false,
        fallbackReason: null,
        hitCount: 3,
        latencyMs: 4.2,
        p95LatencyMs: 6.1,
        withinSla: true,
        correlationId: "corr-xyz",
      },
    });

    expect(event.specversion).toBe(CLOUD_EVENT_SPEC_VERSION);
    expect(event.type).toBe(CLOUD_EVENT_TYPE);
    expect(event.subject).toBe("tenant/tenant-alpha/index/kb");
    expect(event.datacontenttype).toBe("application/json");
    expect(event.data.withinSla).toBe(true);
  });
});
