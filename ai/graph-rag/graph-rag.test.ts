import { describe, expect, test } from "vitest";
import {
  GRAPH_RAG_CLOUD_EVENT_TYPE,
  GRAPH_RAG_FEATURE_ID,
  GRAPH_RAG_SLA_P95_MS,
  GRAPH_SYNC_TABLE_NAME,
  GraphRagAccessError,
  GraphRagService,
  GraphRagValidationError,
  type RebacContext,
  SlaTracker,
  computeDeterministicDigest,
} from "./index";

const TENANT_A_WRITER: RebacContext = {
  tenantId: "tenant-alpha",
  actorId: "actor-writer-1",
  permissions: ["graph:write", "graph:read"],
};

const TENANT_A_READER: RebacContext = {
  tenantId: "tenant-alpha",
  actorId: "actor-reader-1",
  permissions: ["graph:read"],
};

const TENANT_B_READER: RebacContext = {
  tenantId: "tenant-beta",
  actorId: "actor-reader-2",
  permissions: ["graph:read", "graph:write"],
};

describe("R22-F28 LightRAG multi-hop context enrichment", () => {
  test("extracts entities and co-occurrence edges automatically into fmgmake_graph_sync_entities_f28", () => {
    const service = new GraphRagService();
    const result = service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-arch-1",
      resourceId: "res-arch",
      text: "Meridian Engine connects Knowledge Store with Latency Metric for hybrid retrieval.",
    });

    expect(result.tableName).toBe(GRAPH_SYNC_TABLE_NAME);
    expect(result.upsertedEntities.length).toBeGreaterThanOrEqual(3);
    expect(result.upsertedEdges.length).toBeGreaterThanOrEqual(2);
    expect(result.cloudEvent.type).toBe(GRAPH_RAG_CLOUD_EVENT_TYPE);
    expect(result.cloudEvent.data.action).toBe("sync");
  });

  test("upserts explicit entities and increments version on incremental re-sync", () => {
    const service = new GraphRagService();
    const first = service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-v1",
      resourceId: "res-1",
      text: "LightRAG graph sync initial snapshot.",
      entities: [
        {
          label: "LightRAG Engine",
          entityType: "system",
          summary: "Initial summary",
          keywords: ["lightrag", "graph"],
        },
      ],
    });

    const second = service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-v2",
      resourceId: "res-1",
      text: "LightRAG graph sync updated snapshot.",
      entities: [
        {
          label: "LightRAG Engine",
          entityType: "system",
          summary: "Updated summary",
          keywords: ["multihop"],
        },
      ],
    });

    expect(first.upsertedEntities).toHaveLength(1);
    expect(first.upsertedEntities[0]?.version).toBe(1);
    expect(second.upsertedEntities).toHaveLength(1);
    expect(second.upsertedEntities[0]?.version).toBe(2);
    expect(second.upsertedEntities[0]?.keywords).toContain("lightrag");
    expect(second.upsertedEntities[0]?.keywords).toContain("multihop");
  });

  test("produces unique deterministic digests without relying on crypto.createHash", () => {
    const digestA = computeDeterministicDigest("tenant-a|doc-1|payload-a");
    const digestB = computeDeterministicDigest("tenant-a|doc-1|payload-b");
    const digestARepeat = computeDeterministicDigest("tenant-a|doc-1|payload-a");

    expect(digestA).toBe(digestARepeat);
    expect(digestA).not.toBe(digestB);
    expect(digestA).toHaveLength(16);
  });

  test("executes bounded 2-hop hybrid graph traversal with decaying relevance scores", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-chain",
      resourceId: "res-chain",
      text: "Graph chain linking Apollo Gateway to Vector Index and Policy Ledger.",
      entities: [
        { label: "Apollo Gateway", entityType: "system", keywords: ["apollo", "gateway"] },
        { label: "Vector Index", entityType: "system", keywords: ["vector"] },
        { label: "Policy Ledger", entityType: "document", keywords: ["policy"] },
      ],
      edges: [
        { fromLabel: "Apollo Gateway", toLabel: "Vector Index", relation: "queries", weight: 0.9 },
        { fromLabel: "Vector Index", toLabel: "Policy Ledger", relation: "validates", weight: 0.9 },
      ],
    });

    const enriched = service.queryEnrichedContext({
      context: TENANT_A_READER,
      query: "Apollo Gateway",
      maxHops: 2,
    });

    expect(enriched.fallbackMode).toBe("full_2hop");
    expect(enriched.degraded).toBe(false);
    expect(enriched.effectiveHops).toBe(2);

    const graphItems = enriched.items.filter((item) => item.source === "graph");
    expect(graphItems).toHaveLength(3);

    const hop0 = graphItems.find((item) => item.label === "Apollo Gateway");
    const hop1 = graphItems.find((item) => item.label === "Vector Index");
    const hop2 = graphItems.find((item) => item.label === "Policy Ledger");

    expect(hop0?.hopDistance).toBe(0);
    expect(hop1?.hopDistance).toBe(1);
    expect(hop2?.hopDistance).toBe(2);
    expect((hop0?.score ?? 0) > (hop1?.score ?? 0)).toBe(true);
    expect((hop1?.score ?? 0) > (hop2?.score ?? 0)).toBe(true);
    expect(hop2?.relationPath).toEqual(["queries", "validates"]);
  });

  test("enforces strict 2-hop bound and excludes 3-hop distant entities", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-4hop",
      resourceId: "res-4hop",
      text: "Four-node linear chain for hop bound check.",
      entities: [
        { label: "NodeZero", keywords: ["nodezero"] },
        { label: "NodeOne", keywords: ["nodeone"] },
        { label: "NodeTwo", keywords: ["nodetwo"] },
        { label: "NodeThree", keywords: ["nodethree"] },
      ],
      edges: [
        { fromLabel: "NodeZero", toLabel: "NodeOne", relation: "links", weight: 1 },
        { fromLabel: "NodeOne", toLabel: "NodeTwo", relation: "links", weight: 1 },
        { fromLabel: "NodeTwo", toLabel: "NodeThree", relation: "links", weight: 1 },
      ],
    });

    const result = service.queryEnrichedContext({
      context: TENANT_A_READER,
      query: "NodeZero",
      maxHops: 2,
    });

    const labels = result.items.map((item) => item.label);
    expect(labels).toContain("NodeZero");
    expect(labels).toContain("NodeOne");
    expect(labels).toContain("NodeTwo");
    expect(labels).not.toContain("NodeThree");
  });

  test("[SES-1] enforces strict ReBAC tenant isolation across graph and lexical stores", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-secret-a",
      resourceId: "res-a",
      text: "Confidential Meridian Forecast for Tenant Alpha.",
      entities: [{ label: "Meridian Forecast", keywords: ["meridian", "forecast"] }],
    });

    const tenantBResult = service.queryEnrichedContext({
      context: TENANT_B_READER,
      query: "Meridian Forecast",
    });

    expect(tenantBResult.items).toHaveLength(0);
    expect(tenantBResult.visitedEntityIds).toHaveLength(0);
  });

  test("[SES-1] rejects actors lacking required ReBAC read or write permissions", () => {
    const service = new GraphRagService();

    expect(() =>
      service.syncDocument({
        context: TENANT_A_READER,
        sourceDocumentId: "doc-denied",
        resourceId: "res-denied",
        text: "Unauthorized write attempt",
      })
    ).toThrow(GraphRagAccessError);

    expect(() =>
      service.queryEnrichedContext({
        context: {
          tenantId: "tenant-alpha",
          actorId: "actor-no-perms",
          permissions: [],
        },
        query: "anything",
      })
    ).toThrow(GraphRagAccessError);
  });

  test("[SES-1] enforces resource-level ReBAC allowedResourceIds filtering", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-public",
      resourceId: "res-public",
      text: "Public Aurora Spec details.",
      entities: [{ label: "Aurora Spec", keywords: ["aurora", "spec"] }],
    });
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-private",
      resourceId: "res-private",
      text: "Private Aurora Vault credentials.",
      entities: [{ label: "Aurora Vault", keywords: ["aurora", "vault"] }],
    });

    const restrictedReader: RebacContext = {
      tenantId: "tenant-alpha",
      actorId: "actor-limited",
      permissions: ["graph:read"],
      allowedResourceIds: ["res-public"],
    };

    const result = service.queryEnrichedContext({
      context: restrictedReader,
      query: "Aurora",
    });

    expect(result.items.every((item) => item.resourceId === "res-public")).toBe(true);
    expect(result.items.some((item) => item.label === "Aurora Vault")).toBe(false);
  });

  test("[SES-2] degrades to 1-hop traversal when graph store is in degraded_1hop mode", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-degrade",
      resourceId: "res-degrade",
      text: "Chain from SeedAlpha to HopOneBeta to HopTwoGamma.",
      entities: [
        { label: "SeedAlpha", keywords: ["seedalpha"] },
        { label: "HopOneBeta", keywords: ["hoponebeta"] },
        { label: "HopTwoGamma", keywords: ["hoptwogamma"] },
      ],
      edges: [
        { fromLabel: "SeedAlpha", toLabel: "HopOneBeta", relation: "calls", weight: 0.9 },
        { fromLabel: "HopOneBeta", toLabel: "HopTwoGamma", relation: "calls", weight: 0.9 },
      ],
    });

    service.setAvailability("degraded_1hop");
    const result = service.queryEnrichedContext({
      context: TENANT_A_READER,
      query: "SeedAlpha",
      maxHops: 2,
    });

    expect(result.fallbackMode).toBe("degraded_1hop");
    expect(result.degraded).toBe(true);
    expect(result.effectiveHops).toBe(1);
    const labels = result.items.map((item) => item.label);
    expect(labels).toContain("SeedAlpha");
    expect(labels).toContain("HopOneBeta");
    expect(labels).not.toContain("HopTwoGamma");
  });

  test("[SES-2] falls back to lexical_only retrieval when graph store is unavailable", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-fallback",
      resourceId: "res-fallback",
      text: "Fallback resilient indexing ensures uninterrupted search during graph outages.",
      entities: [{ label: "Resilient Indexing", keywords: ["resilient", "indexing"] }],
    });

    service.setAvailability("unavailable");
    const result = service.queryEnrichedContext({
      context: TENANT_A_READER,
      query: "resilient indexing outages",
      maxHops: 2,
    });

    expect(result.fallbackMode).toBe("lexical_only");
    expect(result.degraded).toBe(true);
    expect(result.effectiveHops).toBe(0);
    expect(result.visitedEntityIds).toHaveLength(0);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.source).toBe("lexical");
  });

  test("[SES-3] emits tenant-scoped CloudEvents for sync and enrich operations", () => {
    const service = new GraphRagService();
    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-ce-1",
      resourceId: "res-ce-1",
      text: "CloudEvent telemetry for Meridian Graph.",
    });
    service.queryEnrichedContext({
      context: TENANT_A_READER,
      query: "Meridian Graph",
    });

    const tenantAEvents = service.listCloudEvents(TENANT_A_READER);
    const tenantBEvents = service.listCloudEvents(TENANT_B_READER);

    expect(tenantAEvents).toHaveLength(2);
    expect(tenantBEvents).toHaveLength(0);
    expect(tenantAEvents[0]?.type).toBe(GRAPH_RAG_CLOUD_EVENT_TYPE);
    expect(tenantAEvents[1]?.data.action).toBe("enrich");
  });

  test("tracks P50/P95/max latencies and evaluates < 200ms SLA accurately", () => {
    const tracker = new SlaTracker(GRAPH_RAG_SLA_P95_MS);
    const fastSamples = [12, 18, 25, 40, 55, 62, 70, 88, 95, 110];
    for (const sample of fastSamples) {
      tracker.record(sample);
    }

    const fastSnapshot = tracker.snapshot();
    expect(fastSnapshot.sampleCount).toBe(10);
    expect(fastSnapshot.withinSla).toBe(true);
    expect(fastSnapshot.p95Ms).toBeLessThan(GRAPH_RAG_SLA_P95_MS);

    tracker.record(245);
    const breachedSnapshot = tracker.snapshot();
    expect(breachedSnapshot.withinSla).toBe(false);
    expect(breachedSnapshot.maxMs).toBe(245);
  });

  test("records service query latency with injected clock and reports status metadata", () => {
    let ticks = 0;
    const service = new GraphRagService({
      clock: () => {
        ticks += 42;
        return ticks;
      },
    });

    service.syncDocument({
      context: TENANT_A_WRITER,
      sourceDocumentId: "doc-sla",
      resourceId: "res-sla",
      text: "Deterministic SLA timing verification.",
    });
    const result = service.queryEnrichedContext({
      context: TENANT_A_READER,
      query: "SLA timing",
    });

    expect(result.latencyMs).toBe(42);
    expect(result.slaMet).toBe(true);

    const status = service.getStatus();
    expect(status.featureId).toBe(GRAPH_RAG_FEATURE_ID);
    expect(status.sla.sampleCount).toBe(1);
    expect(status.sla.p95Ms).toBe(42);
    expect(status.sla.withinSla).toBe(true);
  });

  test("throws GraphRagValidationError for empty queries or empty sync text", () => {
    const service = new GraphRagService();

    expect(() =>
      service.queryEnrichedContext({
        context: TENANT_A_READER,
        query: "   ",
      })
    ).toThrow(GraphRagValidationError);

    expect(() =>
      service.syncDocument({
        context: TENANT_A_WRITER,
        sourceDocumentId: "doc-empty",
        resourceId: "res-empty",
        text: "   ",
      })
    ).toThrow(GraphRagValidationError);
  });
});
