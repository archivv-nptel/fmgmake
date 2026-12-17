import {
  GRAPH_SYNC_TABLE_NAME,
  type GraphEdge,
  type GraphRagCloudEvent,
  type GraphStoreAvailability,
  GraphStoreUnavailableError,
  type GraphSyncEntityRow,
  type LexicalChunk,
} from "./types";

const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x9e3779b9;
const FNV_PRIME_A = 0x01000193;
const FNV_PRIME_B = 0x85ebca6b;

export function computeDeterministicDigest(input: string): string {
  let hashA = FNV_OFFSET_A;
  let hashB = FNV_OFFSET_B;

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    hashA = Math.imul(hashA ^ code, FNV_PRIME_A) >>> 0;
    hashB = Math.imul(hashB ^ (code + index), FNV_PRIME_B) >>> 0;
  }

  return `${hashA.toString(16).padStart(8, "0")}${hashB.toString(16).padStart(8, "0")}`;
}

export function normalizeKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function tokenizeText(text: string): string[] {
  const rawTokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2);
  return Array.from(new Set(rawTokens));
}

export interface UpsertEntityPayload {
  readonly tenantId: string;
  readonly entityKey: string;
  readonly label: string;
  readonly entityType: GraphSyncEntityRow["entityType"];
  readonly sourceDocumentId: string;
  readonly resourceId: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly contentDigest: string;
}

export interface UpsertEdgePayload {
  readonly tenantId: string;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly relation: string;
  readonly weight: number;
  readonly sourceDocumentId: string;
  readonly resourceId: string;
}

export interface UpsertLexicalChunkPayload {
  readonly tenantId: string;
  readonly sourceDocumentId: string;
  readonly resourceId: string;
  readonly text: string;
  readonly tokens: readonly string[];
}

export interface RepositoryCounts {
  readonly totalEntities: number;
  readonly totalEdges: number;
  readonly totalLexicalChunks: number;
  readonly emittedEventsCount: number;
}

export class GraphRagRepository {
  public readonly tableName = GRAPH_SYNC_TABLE_NAME;
  private availability: GraphStoreAvailability = "healthy";
  private readonly entities = new Map<string, GraphSyncEntityRow>();
  private readonly edges = new Map<string, GraphEdge>();
  private readonly lexicalChunks = new Map<string, LexicalChunk>();
  private readonly cloudEvents: GraphRagCloudEvent[] = [];

  public setAvailability(next: GraphStoreAvailability): void {
    this.availability = next;
  }

  public getAvailability(): GraphStoreAvailability {
    return this.availability;
  }

  public upsertEntity(payload: UpsertEntityPayload, updatedAt: string): GraphSyncEntityRow {
    this.assertGraphStoreWritable();
    const compositeKey = `${payload.tenantId}::${payload.entityKey}`;
    const existing = this.entities.get(compositeKey);
    const id = existing?.id ?? `ent_${computeDeterministicDigest(compositeKey)}`;
    const mergedKeywords = existing
      ? Array.from(new Set([...existing.keywords, ...payload.keywords]))
      : [...payload.keywords];

    const row: GraphSyncEntityRow = {
      id,
      tenantId: payload.tenantId,
      entityKey: payload.entityKey,
      label: payload.label,
      entityType: payload.entityType,
      sourceDocumentId: payload.sourceDocumentId,
      resourceId: payload.resourceId,
      summary: payload.summary,
      keywords: mergedKeywords,
      contentDigest: payload.contentDigest,
      version: existing ? existing.version + 1 : 1,
      updatedAt,
    };

    this.entities.set(compositeKey, row);
    return row;
  }

  public upsertEdge(payload: UpsertEdgePayload, updatedAt: string): GraphEdge {
    this.assertGraphStoreWritable();
    const normalizedRelation = normalizeKey(payload.relation) || "related_to";
    const compositeKey = `${payload.tenantId}::${payload.fromEntityId}::${payload.toEntityId}::${normalizedRelation}`;
    const existing = this.edges.get(compositeKey);
    const id = existing?.id ?? `edg_${computeDeterministicDigest(compositeKey)}`;
    const clampedWeight = Math.min(1, Math.max(0.05, payload.weight));

    const edge: GraphEdge = {
      id,
      tenantId: payload.tenantId,
      fromEntityId: payload.fromEntityId,
      toEntityId: payload.toEntityId,
      relation: normalizedRelation,
      weight: clampedWeight,
      sourceDocumentId: payload.sourceDocumentId,
      resourceId: payload.resourceId,
      updatedAt,
    };

    this.edges.set(compositeKey, edge);
    return edge;
  }

  public upsertLexicalChunk(payload: UpsertLexicalChunkPayload, updatedAt: string): LexicalChunk {
    const compositeKey = `${payload.tenantId}::${payload.sourceDocumentId}`;
    const id = `lex_${computeDeterministicDigest(compositeKey)}`;
    const chunk: LexicalChunk = {
      id,
      tenantId: payload.tenantId,
      sourceDocumentId: payload.sourceDocumentId,
      resourceId: payload.resourceId,
      text: payload.text,
      tokens: payload.tokens,
      updatedAt,
    };

    this.lexicalChunks.set(compositeKey, chunk);
    return chunk;
  }

  public listEntitiesByTenant(tenantId: string): GraphSyncEntityRow[] {
    this.assertGraphStoreReadable();
    const results: GraphSyncEntityRow[] = [];
    for (const row of this.entities.values()) {
      if (row.tenantId === tenantId) {
        results.push(row);
      }
    }
    return results;
  }

  public listEdgesByTenant(tenantId: string): GraphEdge[] {
    this.assertGraphStoreReadable();
    const results: GraphEdge[] = [];
    for (const edge of this.edges.values()) {
      if (edge.tenantId === tenantId) {
        results.push(edge);
      }
    }
    return results;
  }

  public listLexicalChunksByTenant(tenantId: string): LexicalChunk[] {
    const results: LexicalChunk[] = [];
    for (const chunk of this.lexicalChunks.values()) {
      if (chunk.tenantId === tenantId) {
        results.push(chunk);
      }
    }
    return results;
  }

  public recordCloudEvent(event: GraphRagCloudEvent): void {
    this.cloudEvents.push(event);
  }

  public listCloudEvents(tenantId?: string): GraphRagCloudEvent[] {
    if (!tenantId) {
      return [...this.cloudEvents];
    }
    return this.cloudEvents.filter((event) => event.data.tenantId === tenantId);
  }

  public getCounts(): RepositoryCounts {
    return {
      totalEntities: this.entities.size,
      totalEdges: this.edges.size,
      totalLexicalChunks: this.lexicalChunks.size,
      emittedEventsCount: this.cloudEvents.length,
    };
  }

  public clear(): void {
    this.entities.clear();
    this.edges.clear();
    this.lexicalChunks.clear();
    this.cloudEvents.length = 0;
    this.availability = "healthy";
  }

  private assertGraphStoreReadable(): void {
    if (this.availability === "unavailable") {
      throw new GraphStoreUnavailableError(`Graph store table ${this.tableName} is currently unavailable`);
    }
  }

  private assertGraphStoreWritable(): void {
    if (this.availability === "unavailable") {
      throw new GraphStoreUnavailableError(`Graph store table ${this.tableName} is unavailable for writes`);
    }
  }
}
