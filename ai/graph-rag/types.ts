export const GRAPH_RAG_FEATURE_ID = "R22-F28" as const;
export const GRAPH_RAG_OWNER = "R42" as const;
export const GRAPH_RAG_OWNERSHIP = "OWN-08" as const;
export const GRAPH_RAG_CONTRACT_ID = "contracts.rag.graph.http.v1" as const;
export const GRAPH_RAG_ADAPTER_KIND = "THIN-ADAPTER" as const;
export const GRAPH_RAG_API_ROUTE = "/api/v2/fmgmake/r42-lightrag-multi-hop-context-enrichment" as const;
export const GRAPH_SYNC_TABLE_NAME = "fmgmake_graph_sync_entities_f28" as const;
export const GRAPH_RAG_CLOUD_EVENT_TYPE =
  "com.meridian.r22.r42_lightrag_multi_hop_context_enrichment.v1" as const;
export const GRAPH_RAG_SLA_P95_MS = 200;
export const GRAPH_RAG_MAX_HOPS = 2;

export type EntityType = "concept" | "person" | "organization" | "document" | "system" | "metric";

export type RebacPermission = "graph:read" | "graph:write" | "graph:admin";

export type FallbackMode = "full_2hop" | "degraded_1hop" | "lexical_only";

export type GraphStoreAvailability = "healthy" | "degraded_1hop" | "unavailable";

export interface RebacContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly permissions: readonly RebacPermission[];
  readonly allowedResourceIds?: readonly string[];
}

export interface GraphSyncEntityRow {
  readonly id: string;
  readonly tenantId: string;
  readonly entityKey: string;
  readonly label: string;
  readonly entityType: EntityType;
  readonly sourceDocumentId: string;
  readonly resourceId: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly contentDigest: string;
  readonly version: number;
  readonly updatedAt: string;
}

export interface GraphEdge {
  readonly id: string;
  readonly tenantId: string;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly relation: string;
  readonly weight: number;
  readonly sourceDocumentId: string;
  readonly resourceId: string;
  readonly updatedAt: string;
}

export interface LexicalChunk {
  readonly id: string;
  readonly tenantId: string;
  readonly sourceDocumentId: string;
  readonly resourceId: string;
  readonly text: string;
  readonly tokens: readonly string[];
  readonly updatedAt: string;
}

export interface ExtractedEntityDraft {
  readonly label: string;
  readonly entityType?: EntityType;
  readonly summary?: string;
  readonly keywords?: readonly string[];
}

export interface ExtractedEdgeDraft {
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly relation: string;
  readonly weight?: number;
}

export interface IncrementalSyncInput {
  readonly context: RebacContext;
  readonly sourceDocumentId: string;
  readonly resourceId: string;
  readonly text: string;
  readonly entities?: readonly ExtractedEntityDraft[];
  readonly edges?: readonly ExtractedEdgeDraft[];
}

export interface GraphRagCloudEventData {
  readonly action: "sync" | "enrich";
  readonly tenantId: string;
  readonly actorId: string;
  readonly tableName: typeof GRAPH_SYNC_TABLE_NAME;
  readonly fallbackMode?: FallbackMode;
  readonly entityCount?: number;
  readonly edgeCount?: number;
  readonly resultCount?: number;
  readonly latencyMs?: number;
  readonly digest: string;
}

export interface GraphRagCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof GRAPH_RAG_CLOUD_EVENT_TYPE;
  readonly source: string;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: GraphRagCloudEventData;
}

export interface IncrementalSyncResult {
  readonly tableName: typeof GRAPH_SYNC_TABLE_NAME;
  readonly tenantId: string;
  readonly sourceDocumentId: string;
  readonly upsertedEntities: readonly GraphSyncEntityRow[];
  readonly upsertedEdges: readonly GraphEdge[];
  readonly lexicalChunkId: string;
  readonly contentDigest: string;
  readonly cloudEvent: GraphRagCloudEvent;
}

export interface EnrichmentQueryInput {
  readonly context: RebacContext;
  readonly query: string;
  readonly maxHops?: 1 | 2;
  readonly topK?: number;
  readonly minScore?: number;
}

export interface EnrichedContextItem {
  readonly id: string;
  readonly source: "graph" | "lexical";
  readonly hopDistance: number;
  readonly label: string;
  readonly snippet: string;
  readonly score: number;
  readonly entityType?: EntityType;
  readonly relationPath: readonly string[];
  readonly sourceDocumentId: string;
  readonly resourceId: string;
}

export interface EnrichmentQueryResult {
  readonly tenantId: string;
  readonly query: string;
  readonly requestedHops: number;
  readonly effectiveHops: number;
  readonly fallbackMode: FallbackMode;
  readonly degraded: boolean;
  readonly degradedReason?: string;
  readonly items: readonly EnrichedContextItem[];
  readonly visitedEntityIds: readonly string[];
  readonly latencyMs: number;
  readonly slaMet: boolean;
  readonly cloudEvent: GraphRagCloudEvent;
}

export interface SlaSnapshot {
  readonly targetP95Ms: number;
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly withinSla: boolean;
}

export interface GraphRagStatusSnapshot {
  readonly featureId: typeof GRAPH_RAG_FEATURE_ID;
  readonly owner: typeof GRAPH_RAG_OWNER;
  readonly ownership: typeof GRAPH_RAG_OWNERSHIP;
  readonly contractId: typeof GRAPH_RAG_CONTRACT_ID;
  readonly adapterKind: typeof GRAPH_RAG_ADAPTER_KIND;
  readonly apiRoute: typeof GRAPH_RAG_API_ROUTE;
  readonly tableName: typeof GRAPH_SYNC_TABLE_NAME;
  readonly cloudEventType: typeof GRAPH_RAG_CLOUD_EVENT_TYPE;
  readonly availability: GraphStoreAvailability;
  readonly sla: SlaSnapshot;
  readonly totalEntities: number;
  readonly totalEdges: number;
  readonly totalLexicalChunks: number;
  readonly emittedEventsCount: number;
}

export class GraphRagValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "GraphRagValidationError";
  }
}

export class GraphRagAccessError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "GraphRagAccessError";
  }
}

export class GraphStoreUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "GraphStoreUnavailableError";
  }
}
