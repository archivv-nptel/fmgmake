import { GraphRagRepository, computeDeterministicDigest, normalizeKey, tokenizeText } from "./repository";
import {
  type EnrichedContextItem,
  type EnrichmentQueryInput,
  type EnrichmentQueryResult,
  type EntityType,
  type ExtractedEdgeDraft,
  type ExtractedEntityDraft,
  type FallbackMode,
  GRAPH_RAG_ADAPTER_KIND,
  GRAPH_RAG_API_ROUTE,
  GRAPH_RAG_CLOUD_EVENT_TYPE,
  GRAPH_RAG_CONTRACT_ID,
  GRAPH_RAG_FEATURE_ID,
  GRAPH_RAG_MAX_HOPS,
  GRAPH_RAG_OWNER,
  GRAPH_RAG_OWNERSHIP,
  GRAPH_RAG_SLA_P95_MS,
  GRAPH_SYNC_TABLE_NAME,
  type GraphEdge,
  GraphRagAccessError,
  type GraphRagCloudEvent,
  type GraphRagCloudEventData,
  type GraphRagStatusSnapshot,
  GraphRagValidationError,
  type GraphStoreAvailability,
  GraphStoreUnavailableError,
  type GraphSyncEntityRow,
  type IncrementalSyncInput,
  type IncrementalSyncResult,
  type LexicalChunk,
  type RebacContext,
  type RebacPermission,
  type SlaSnapshot,
} from "./types";

const HOP_DECAY_ONE = 0.72;
const HOP_DECAY_TWO = 0.48;
const DEFAULT_TOP_K = 8;
const DEFAULT_MIN_SCORE = 0.05;
const DEFAULT_EDGE_WEIGHT = 0.8;

export interface GraphRagServiceOptions {
  readonly repository?: GraphRagRepository;
  readonly clock?: () => number;
  readonly now?: () => Date;
  readonly slaTargetP95Ms?: number;
}

export class SlaTracker {
  private readonly samples: number[] = [];
  private readonly targetP95Ms: number;

  public constructor(targetP95Ms = GRAPH_RAG_SLA_P95_MS) {
    this.targetP95Ms = targetP95Ms;
  }

  public record(latencyMs: number): void {
    const safeLatency = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0;
    this.samples.push(Math.round(safeLatency * 100) / 100);
  }

  public snapshot(): SlaSnapshot {
    if (this.samples.length === 0) {
      return {
        targetP95Ms: this.targetP95Ms,
        sampleCount: 0,
        p50Ms: 0,
        p95Ms: 0,
        maxMs: 0,
        withinSla: true,
      };
    }

    const ordered = this.samples.toSorted((left, right) => left - right);
    const p50Ms = pickPercentile(ordered, 0.5);
    const p95Ms = pickPercentile(ordered, 0.95);
    const maxMs = ordered[ordered.length - 1] ?? 0;

    return {
      targetP95Ms: this.targetP95Ms,
      sampleCount: ordered.length,
      p50Ms,
      p95Ms,
      maxMs,
      withinSla: p95Ms < this.targetP95Ms,
    };
  }

  public reset(): void {
    this.samples.length = 0;
  }
}

function pickPercentile(sorted: readonly number[], percentile: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * percentile) - 1));
  return sorted[index] ?? 0;
}

function assertRebacPermission(context: RebacContext, required: RebacPermission): void {
  if (!context.tenantId.trim() || !context.actorId.trim()) {
    throw new GraphRagValidationError("ReBAC context requires non-empty tenantId and actorId");
  }

  const hasAccess = context.permissions.includes("graph:admin") || context.permissions.includes(required);

  if (!hasAccess) {
    throw new GraphRagAccessError(
      `Actor ${context.actorId} lacks ${required} permission for tenant ${context.tenantId}`
    );
  }
}

function isResourceAllowed(context: RebacContext, resourceId: string): boolean {
  if (!context.allowedResourceIds) {
    return true;
  }
  return context.allowedResourceIds.includes(resourceId);
}

function inferEntityType(label: string): EntityType {
  const lower = label.toLowerCase();
  if (lower.includes("metric") || lower.includes("sla") || lower.includes("latency")) {
    return "metric";
  }
  if (lower.includes("service") || lower.includes("engine") || lower.includes("store")) {
    return "system";
  }
  if (lower.includes("inc") || lower.includes("corp") || lower.includes("team")) {
    return "organization";
  }
  return "concept";
}

function extractAutoEntities(text: string): ExtractedEntityDraft[] {
  const matches = text.match(/\b[A-Z][A-Za-z0-9_-]+(?:\s+[A-Z][A-Za-z0-9_-]+){0,2}\b/g);
  const seen = new Set<string>();
  const drafts: ExtractedEntityDraft[] = [];

  for (const raw of matches ?? []) {
    const key = normalizeKey(raw);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    drafts.push({
      label: raw.trim(),
      entityType: inferEntityType(raw),
      summary: text.slice(0, 160),
      keywords: tokenizeText(raw),
    });
  }

  return drafts;
}

function buildAutoEdges(entities: readonly ExtractedEntityDraft[]): ExtractedEdgeDraft[] {
  const edges: ExtractedEdgeDraft[] = [];
  for (let index = 0; index < entities.length - 1; index += 1) {
    const current = entities[index];
    const next = entities[index + 1];
    if (current && next) {
      edges.push({
        fromLabel: current.label,
        toLabel: next.label,
        relation: "co_occurs_with",
        weight: 0.75,
      });
    }
  }
  return edges;
}

function scoreTokenOverlap(queryTokens: readonly string[], candidateTokens: readonly string[]): number {
  if (queryTokens.length === 0 || candidateTokens.length === 0) {
    return 0;
  }
  const candidateSet = new Set(candidateTokens);
  let matched = 0;
  for (const token of queryTokens) {
    if (candidateSet.has(token)) {
      matched += 1;
    }
  }
  return matched / queryTokens.length;
}

function buildAdjacency(edges: readonly GraphEdge[]): Map<string, GraphEdge[]> {
  const adjacency = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const forward = adjacency.get(edge.fromEntityId) ?? [];
    forward.push(edge);
    adjacency.set(edge.fromEntityId, forward);

    const reverse = adjacency.get(edge.toEntityId) ?? [];
    reverse.push({
      ...edge,
      fromEntityId: edge.toEntityId,
      toEntityId: edge.fromEntityId,
    });
    adjacency.set(edge.toEntityId, reverse);
  }
  return adjacency;
}

interface TraversalNode {
  readonly entity: GraphSyncEntityRow;
  readonly hopDistance: number;
  readonly score: number;
  readonly relationPath: readonly string[];
}

function findSeedNodes(
  queryTokens: readonly string[],
  entities: readonly GraphSyncEntityRow[]
): TraversalNode[] {
  const seeds: TraversalNode[] = [];
  for (const entity of entities) {
    const entityTokens = tokenizeText(`${entity.label} ${entity.keywords.join(" ")}`);
    const overlap = scoreTokenOverlap(queryTokens, entityTokens);
    if (overlap > 0) {
      seeds.push({
        entity,
        hopDistance: 0,
        score: Math.round(overlap * 1000) / 1000,
        relationPath: [],
      });
    }
  }
  return seeds;
}

function expandBoundedHops(
  seeds: readonly TraversalNode[],
  entityById: ReadonlyMap<string, GraphSyncEntityRow>,
  adjacency: ReadonlyMap<string, GraphEdge[]>,
  effectiveHops: number
): Map<string, TraversalNode> {
  const bestByEntityId = new Map<string, TraversalNode>();
  const queue: TraversalNode[] = [];

  for (const seed of seeds) {
    bestByEntityId.set(seed.entity.id, seed);
    queue.push(seed);
  }

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || current.hopDistance >= effectiveHops) {
      continue;
    }
    const nextHop = current.hopDistance + 1;
    const decay = nextHop === 1 ? HOP_DECAY_ONE : HOP_DECAY_TWO;
    const neighbors = adjacency.get(current.entity.id) ?? [];

    for (const edge of neighbors) {
      const target = entityById.get(edge.toEntityId);
      if (!target) {
        continue;
      }
      const nextScore = Math.round(current.score * edge.weight * decay * 1000) / 1000;
      const existing = bestByEntityId.get(target.id);
      if (existing && existing.score >= nextScore) {
        continue;
      }
      const nextNode: TraversalNode = {
        entity: target,
        hopDistance: nextHop,
        score: nextScore,
        relationPath: [...current.relationPath, edge.relation],
      };
      bestByEntityId.set(target.id, nextNode);
      queue.push(nextNode);
    }
  }

  return bestByEntityId;
}

function buildLexicalItems(
  queryTokens: readonly string[],
  chunks: readonly LexicalChunk[],
  context: RebacContext
): EnrichedContextItem[] {
  const items: EnrichedContextItem[] = [];
  for (const chunk of chunks) {
    if (!isResourceAllowed(context, chunk.resourceId)) {
      continue;
    }
    const overlap = scoreTokenOverlap(queryTokens, chunk.tokens);
    if (overlap <= 0) {
      continue;
    }
    items.push({
      id: chunk.id,
      source: "lexical",
      hopDistance: 0,
      label: chunk.sourceDocumentId,
      snippet: chunk.text.slice(0, 220),
      score: Math.round(overlap * 0.85 * 1000) / 1000,
      relationPath: [],
      sourceDocumentId: chunk.sourceDocumentId,
      resourceId: chunk.resourceId,
    });
  }
  return items;
}

function rankContextItems(
  items: readonly EnrichedContextItem[],
  minScore: number,
  topK: number
): EnrichedContextItem[] {
  return items
    .filter((item) => item.score >= minScore)
    .toSorted(
      (left, right) =>
        right.score - left.score || left.hopDistance - right.hopDistance || left.id.localeCompare(right.id)
    )
    .slice(0, topK);
}

export class GraphRagService {
  private readonly repository: GraphRagRepository;
  private readonly slaTracker: SlaTracker;
  private readonly clock: () => number;
  private readonly now: () => Date;
  private eventSequence = 0;

  public constructor(options: GraphRagServiceOptions = {}) {
    this.repository = options.repository ?? new GraphRagRepository();
    this.slaTracker = new SlaTracker(options.slaTargetP95Ms ?? GRAPH_RAG_SLA_P95_MS);
    this.clock = options.clock ?? (() => performance.now());
    this.now = options.now ?? (() => new Date());
  }

  public setAvailability(availability: GraphStoreAvailability): void {
    this.repository.setAvailability(availability);
  }

  public getAvailability(): GraphStoreAvailability {
    return this.repository.getAvailability();
  }

  public syncDocument(input: IncrementalSyncInput): IncrementalSyncResult {
    assertRebacPermission(input.context, "graph:write");
    this.validateSyncInput(input);

    const timestamp = this.now().toISOString();
    const contentDigest = computeDeterministicDigest(
      `${input.context.tenantId}|${input.sourceDocumentId}|${input.text}`
    );
    const chunk = this.repository.upsertLexicalChunk(
      {
        tenantId: input.context.tenantId,
        sourceDocumentId: input.sourceDocumentId,
        resourceId: input.resourceId,
        text: input.text.trim(),
        tokens: tokenizeText(input.text),
      },
      timestamp
    );

    const entityDrafts = this.resolveEntityDrafts(input);
    const upsertedEntities = this.persistEntities(input, entityDrafts, contentDigest, timestamp);
    const upsertedEdges = this.persistEdges(input, entityDrafts, upsertedEntities, timestamp);

    const cloudEvent = this.emitCloudEvent(
      input.context.tenantId,
      input.sourceDocumentId,
      {
        action: "sync",
        tenantId: input.context.tenantId,
        actorId: input.context.actorId,
        tableName: GRAPH_SYNC_TABLE_NAME,
        entityCount: upsertedEntities.length,
        edgeCount: upsertedEdges.length,
        digest: contentDigest,
      },
      timestamp
    );

    return {
      tableName: GRAPH_SYNC_TABLE_NAME,
      tenantId: input.context.tenantId,
      sourceDocumentId: input.sourceDocumentId,
      upsertedEntities,
      upsertedEdges,
      lexicalChunkId: chunk.id,
      contentDigest,
      cloudEvent,
    };
  }

  public queryEnrichedContext(input: EnrichmentQueryInput): EnrichmentQueryResult {
    assertRebacPermission(input.context, "graph:read");
    const trimmedQuery = input.query.trim();
    if (!trimmedQuery) {
      throw new GraphRagValidationError("Enrichment query must not be empty");
    }

    const startMs = this.clock();
    const requestedHops = Math.min(GRAPH_RAG_MAX_HOPS, Math.max(1, input.maxHops ?? 2));
    const topK = Math.max(1, Math.min(50, input.topK ?? DEFAULT_TOP_K));
    const minScore = input.minScore ?? DEFAULT_MIN_SCORE;
    const queryTokens = tokenizeText(trimmedQuery);

    const retrieval = this.executeHybridRetrieval(input.context, queryTokens, requestedHops);
    const rankedItems = rankContextItems(retrieval.items, minScore, topK);

    const latencyMs = Math.max(0, Math.round((this.clock() - startMs) * 100) / 100);
    this.slaTracker.record(latencyMs);

    const timestamp = this.now().toISOString();
    const queryDigest = computeDeterministicDigest(
      `${input.context.tenantId}|${trimmedQuery}|${retrieval.fallbackMode}|${rankedItems.length}`
    );
    const cloudEvent = this.emitCloudEvent(
      input.context.tenantId,
      `query:${queryDigest}`,
      {
        action: "enrich",
        tenantId: input.context.tenantId,
        actorId: input.context.actorId,
        tableName: GRAPH_SYNC_TABLE_NAME,
        fallbackMode: retrieval.fallbackMode,
        resultCount: rankedItems.length,
        latencyMs,
        digest: queryDigest,
      },
      timestamp
    );

    return {
      tenantId: input.context.tenantId,
      query: trimmedQuery,
      requestedHops,
      effectiveHops: retrieval.effectiveHops,
      fallbackMode: retrieval.fallbackMode,
      degraded: retrieval.degraded,
      ...(retrieval.degradedReason ? { degradedReason: retrieval.degradedReason } : {}),
      items: rankedItems,
      visitedEntityIds: retrieval.visitedEntityIds,
      latencyMs,
      slaMet: latencyMs < GRAPH_RAG_SLA_P95_MS,
      cloudEvent,
    };
  }

  public listCloudEvents(context: RebacContext): GraphRagCloudEvent[] {
    assertRebacPermission(context, "graph:read");
    return this.repository.listCloudEvents(context.tenantId);
  }

  public getStatus(): GraphRagStatusSnapshot {
    const counts = this.repository.getCounts();
    return {
      featureId: GRAPH_RAG_FEATURE_ID,
      owner: GRAPH_RAG_OWNER,
      ownership: GRAPH_RAG_OWNERSHIP,
      contractId: GRAPH_RAG_CONTRACT_ID,
      adapterKind: GRAPH_RAG_ADAPTER_KIND,
      apiRoute: GRAPH_RAG_API_ROUTE,
      tableName: GRAPH_SYNC_TABLE_NAME,
      cloudEventType: GRAPH_RAG_CLOUD_EVENT_TYPE,
      availability: this.repository.getAvailability(),
      sla: this.slaTracker.snapshot(),
      ...counts,
    };
  }

  public reset(): void {
    this.repository.clear();
    this.slaTracker.reset();
    this.eventSequence = 0;
  }

  private validateSyncInput(input: IncrementalSyncInput): void {
    if (!input.sourceDocumentId.trim() || !input.resourceId.trim()) {
      throw new GraphRagValidationError("sourceDocumentId and resourceId are required");
    }
    if (!input.text.trim()) {
      throw new GraphRagValidationError("Sync text payload must not be empty");
    }
  }

  private resolveEntityDrafts(input: IncrementalSyncInput): ExtractedEntityDraft[] {
    if (input.entities && input.entities.length > 0) {
      return [...input.entities];
    }
    const autoEntities = extractAutoEntities(input.text);
    if (autoEntities.length > 0) {
      return autoEntities;
    }
    return [
      {
        label: input.sourceDocumentId,
        entityType: "document",
        summary: input.text.slice(0, 160),
        keywords: tokenizeText(input.text).slice(0, 8),
      },
    ];
  }

  private persistEntities(
    input: IncrementalSyncInput,
    drafts: readonly ExtractedEntityDraft[],
    contentDigest: string,
    timestamp: string
  ): GraphSyncEntityRow[] {
    const persisted: GraphSyncEntityRow[] = [];
    for (const draft of drafts) {
      const entityKey = normalizeKey(draft.label);
      if (!entityKey) {
        continue;
      }
      const row = this.repository.upsertEntity(
        {
          tenantId: input.context.tenantId,
          entityKey,
          label: draft.label.trim(),
          entityType: draft.entityType ?? inferEntityType(draft.label),
          sourceDocumentId: input.sourceDocumentId,
          resourceId: input.resourceId,
          summary: draft.summary?.trim() || input.text.slice(0, 160),
          keywords: draft.keywords ?? tokenizeText(draft.label),
          contentDigest,
        },
        timestamp
      );
      persisted.push(row);
    }
    return persisted;
  }

  private persistEdges(
    input: IncrementalSyncInput,
    drafts: readonly ExtractedEntityDraft[],
    entities: readonly GraphSyncEntityRow[],
    timestamp: string
  ): GraphEdge[] {
    const idByKey = new Map<string, string>();
    for (const entity of entities) {
      idByKey.set(entity.entityKey, entity.id);
    }

    const edgeDrafts = input.edges && input.edges.length > 0 ? input.edges : buildAutoEdges(drafts);
    const persisted: GraphEdge[] = [];

    for (const edgeDraft of edgeDrafts) {
      const fromId = idByKey.get(normalizeKey(edgeDraft.fromLabel));
      const toId = idByKey.get(normalizeKey(edgeDraft.toLabel));
      if (!fromId || !toId || fromId === toId) {
        continue;
      }
      const edge = this.repository.upsertEdge(
        {
          tenantId: input.context.tenantId,
          fromEntityId: fromId,
          toEntityId: toId,
          relation: edgeDraft.relation,
          weight: edgeDraft.weight ?? DEFAULT_EDGE_WEIGHT,
          sourceDocumentId: input.sourceDocumentId,
          resourceId: input.resourceId,
        },
        timestamp
      );
      persisted.push(edge);
    }

    return persisted;
  }

  private executeHybridRetrieval(
    context: RebacContext,
    queryTokens: readonly string[],
    requestedHops: number
  ): {
    readonly items: EnrichedContextItem[];
    readonly visitedEntityIds: string[];
    readonly effectiveHops: number;
    readonly fallbackMode: FallbackMode;
    readonly degraded: boolean;
    readonly degradedReason?: string;
  } {
    const lexicalChunks = this.repository.listLexicalChunksByTenant(context.tenantId);
    const lexicalItems = buildLexicalItems(queryTokens, lexicalChunks, context);
    const availability = this.repository.getAvailability();

    if (availability === "unavailable") {
      return {
        items: lexicalItems,
        visitedEntityIds: [],
        effectiveHops: 0,
        fallbackMode: "lexical_only",
        degraded: true,
        degradedReason: "Graph store unavailable; served lexical-only fallback",
      };
    }

    const isOneHopDegraded = availability === "degraded_1hop";
    const effectiveHops = isOneHopDegraded ? 1 : requestedHops;

    try {
      const graphResult = this.traverseTenantGraph(context, queryTokens, effectiveHops);
      return {
        items: [...graphResult.items, ...lexicalItems],
        visitedEntityIds: graphResult.visitedEntityIds,
        effectiveHops,
        fallbackMode: isOneHopDegraded ? "degraded_1hop" : "full_2hop",
        degraded: isOneHopDegraded,
        ...(isOneHopDegraded ? { degradedReason: "Graph store degraded; capped traversal to 1-hop" } : {}),
      };
    } catch (error: unknown) {
      if (error instanceof GraphStoreUnavailableError) {
        return {
          items: lexicalItems,
          visitedEntityIds: [],
          effectiveHops: 0,
          fallbackMode: "lexical_only",
          degraded: true,
          degradedReason: error.message,
        };
      }
      throw error;
    }
  }

  private traverseTenantGraph(
    context: RebacContext,
    queryTokens: readonly string[],
    effectiveHops: number
  ): { readonly items: EnrichedContextItem[]; readonly visitedEntityIds: string[] } {
    const allEntities = this.repository
      .listEntitiesByTenant(context.tenantId)
      .filter((entity) => isResourceAllowed(context, entity.resourceId));
    const entityById = new Map<string, GraphSyncEntityRow>();
    for (const entity of allEntities) {
      entityById.set(entity.id, entity);
    }

    const allowedEdges = this.repository
      .listEdgesByTenant(context.tenantId)
      .filter(
        (edge) =>
          isResourceAllowed(context, edge.resourceId) &&
          entityById.has(edge.fromEntityId) &&
          entityById.has(edge.toEntityId)
      );

    const seeds = findSeedNodes(queryTokens, allEntities);
    const adjacency = buildAdjacency(allowedEdges);
    const visited = expandBoundedHops(seeds, entityById, adjacency, effectiveHops);

    const items: EnrichedContextItem[] = [];
    for (const node of visited.values()) {
      items.push({
        id: node.entity.id,
        source: "graph",
        hopDistance: node.hopDistance,
        label: node.entity.label,
        snippet: node.entity.summary,
        score: node.score,
        entityType: node.entity.entityType,
        relationPath: node.relationPath,
        sourceDocumentId: node.entity.sourceDocumentId,
        resourceId: node.entity.resourceId,
      });
    }

    return {
      items,
      visitedEntityIds: Array.from(visited.keys()),
    };
  }

  private emitCloudEvent(
    tenantId: string,
    subject: string,
    data: GraphRagCloudEventData,
    timestamp: string
  ): GraphRagCloudEvent {
    this.eventSequence += 1;
    const id = `evt_${computeDeterministicDigest(
      `${tenantId}|${subject}|${timestamp}|${this.eventSequence}`
    )}`;
    const event: GraphRagCloudEvent = {
      specversion: "1.0",
      id,
      type: GRAPH_RAG_CLOUD_EVENT_TYPE,
      source: GRAPH_RAG_API_ROUTE,
      time: timestamp,
      subject,
      datacontenttype: "application/json",
      data,
    };
    this.repository.recordCloudEvent(event);
    return event;
  }
}
