import {
  DEFAULT_BM25_B,
  DEFAULT_BM25_K1,
  DEFAULT_RRF_K,
  type HybridSearchCloudEvent,
  type HybridSearchHit,
  SYNC_CHECKPOINT_TABLE,
  type SearchDocument,
  type SearchSyncCheckpoint,
} from "./r24_hybrid_lexical_vector_search_adapter_schema";

export interface LexicalScoredDoc {
  readonly document: SearchDocument;
  readonly bm25Score: number;
  readonly rank: number;
  readonly matchedTerms: readonly string[];
}

export interface VectorScoredDoc {
  readonly document: SearchDocument;
  readonly vectorScore: number;
  readonly rank: number;
}

export interface VectorSearchBackend {
  isAvailable(): boolean;
  searchQuantizedAnn(
    tenantId: string,
    indexName: string,
    queryVector: readonly number[],
    documents: readonly SearchDocument[],
    topK: number
  ): Promise<readonly VectorScoredDoc[]>;
}

export interface SyncCheckpointStore {
  getCheckpoint(tenantId: string, indexName: string): SearchSyncCheckpoint | null;
  upsertCheckpoint(checkpoint: SearchSyncCheckpoint): SearchSyncCheckpoint;
  listCheckpointsByTenant(tenantId: string): readonly SearchSyncCheckpoint[];
}

export interface CloudEventSink {
  emit(event: HybridSearchCloudEvent): void;
  listEvents(): readonly HybridSearchCloudEvent[];
}

export function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

export function quantizeVectorInt8(vector: readonly number[]): readonly number[] {
  if (vector.length === 0) {
    return [];
  }
  let maxAbs = 0;
  for (const val of vector) {
    const absVal = Math.abs(val);
    if (absVal > maxAbs) {
      maxAbs = absVal;
    }
  }
  if (maxAbs === 0) {
    return vector.map(() => 0);
  }
  return vector.map((val) => {
    const scaled = Math.round((val / maxAbs) * 127);
    return Math.max(-127, Math.min(127, scaled));
  });
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(-1, Math.min(1, raw));
}

function buildSnippet(doc: SearchDocument, matchedTerms: readonly string[]): string {
  const source = doc.body.trim().length > 0 ? doc.body.trim() : doc.title.trim();
  if (source.length <= 160) {
    return source;
  }
  const lower = source.toLowerCase();
  for (const term of matchedTerms) {
    const pos = lower.indexOf(term);
    if (pos >= 0) {
      const start = Math.max(0, pos - 40);
      const end = Math.min(source.length, start + 160);
      const prefix = start > 0 ? "..." : "";
      const suffix = end < source.length ? "..." : "";
      return `${prefix}${source.slice(start, end)}${suffix}`;
    }
  }
  return `${source.slice(0, 157)}...`;
}

export function computeBm25Scores(
  query: string,
  documents: readonly SearchDocument[],
  k1: number = DEFAULT_BM25_K1,
  b: number = DEFAULT_BM25_B
): readonly LexicalScoredDoc[] {
  const queryTerms = Array.from(new Set(tokenize(query)));
  if (queryTerms.length === 0 || documents.length === 0) {
    return [];
  }

  const tokenizedDocs = documents.map((doc) => {
    const titleTokens = tokenize(doc.title);
    const bodyTokens = tokenize(doc.body);
    const tagTokens = tokenize(doc.tags.join(" "));
    // Title terms get a 2x term-frequency boost for lexical precision.
    const combined = [...titleTokens, ...titleTokens, ...bodyTokens, ...tagTokens];
    const termFreqs = new Map<string, number>();
    for (const token of combined) {
      termFreqs.set(token, (termFreqs.get(token) ?? 0) + 1);
    }
    return {
      doc,
      length: combined.length,
      termFreqs,
    };
  });

  const docCount = tokenizedDocs.length;
  const totalLength = tokenizedDocs.reduce((acc, item) => acc + item.length, 0);
  const avgDocLength = docCount > 0 ? Math.max(1, totalLength / docCount) : 1;

  const docFreqs = new Map<string, number>();
  for (const term of queryTerms) {
    let df = 0;
    for (const item of tokenizedDocs) {
      if ((item.termFreqs.get(term) ?? 0) > 0) {
        df += 1;
      }
    }
    docFreqs.set(term, df);
  }

  const scored: Array<{
    readonly document: SearchDocument;
    readonly bm25Score: number;
    readonly matchedTerms: readonly string[];
  }> = [];

  for (const item of tokenizedDocs) {
    let score = 0;
    const matchedTerms: string[] = [];

    for (const term of queryTerms) {
      const tf = item.termFreqs.get(term) ?? 0;
      if (tf === 0) {
        continue;
      }
      matchedTerms.push(term);
      const df = docFreqs.get(term) ?? 0;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const numerator = tf * (k1 + 1);
      const denominator = tf + k1 * (1 - b + b * (item.length / avgDocLength));
      score += idf * (numerator / denominator);
    }

    if (score > 0) {
      scored.push({
        document: item.doc,
        bm25Score: Number(score.toFixed(6)),
        matchedTerms,
      });
    }
  }

  scored.sort((left, right) => {
    if (right.bm25Score !== left.bm25Score) {
      return right.bm25Score - left.bm25Score;
    }
    return left.document.id.localeCompare(right.document.id);
  });

  return scored.map((entry, idx) => ({
    document: entry.document,
    bm25Score: entry.bm25Score,
    rank: idx + 1,
    matchedTerms: entry.matchedTerms,
  }));
}

export function computeReciprocalRankFusion(params: {
  readonly lexicalHits: readonly LexicalScoredDoc[];
  readonly vectorHits: readonly VectorScoredDoc[];
  readonly rrfK?: number;
  readonly lexicalWeight?: number;
  readonly vectorWeight?: number;
  readonly topK: number;
}): readonly HybridSearchHit[] {
  const k = params.rrfK ?? DEFAULT_RRF_K;
  const lexicalWeight = params.lexicalWeight ?? 1;
  const vectorWeight = params.vectorWeight ?? 1;

  interface MergedCandidate {
    document: SearchDocument;
    bm25Score: number;
    vectorScore: number;
    lexicalRank: number | null;
    vectorRank: number | null;
    rrfScore: number;
    matchedTerms: readonly string[];
  }

  const byDocId = new Map<string, MergedCandidate>();

  for (const lex of params.lexicalHits) {
    const contribution = lexicalWeight * (1 / (k + lex.rank));
    byDocId.set(lex.document.id, {
      document: lex.document,
      bm25Score: lex.bm25Score,
      vectorScore: 0,
      lexicalRank: lex.rank,
      vectorRank: null,
      rrfScore: contribution,
      matchedTerms: lex.matchedTerms,
    });
  }

  for (const vec of params.vectorHits) {
    const contribution = vectorWeight * (1 / (k + vec.rank));
    const existing = byDocId.get(vec.document.id);
    if (existing !== undefined) {
      existing.vectorScore = vec.vectorScore;
      existing.vectorRank = vec.rank;
      existing.rrfScore += contribution;
    } else {
      byDocId.set(vec.document.id, {
        document: vec.document,
        bm25Score: 0,
        vectorScore: vec.vectorScore,
        lexicalRank: null,
        vectorRank: vec.rank,
        rrfScore: contribution,
        matchedTerms: [],
      });
    }
  }

  const merged = Array.from(byDocId.values());
  merged.sort((left, right) => {
    if (right.rrfScore !== left.rrfScore) {
      return right.rrfScore - left.rrfScore;
    }
    if (right.bm25Score !== left.bm25Score) {
      return right.bm25Score - left.bm25Score;
    }
    if (right.vectorScore !== left.vectorScore) {
      return right.vectorScore - left.vectorScore;
    }
    return left.document.id.localeCompare(right.document.id);
  });

  return merged.slice(0, params.topK).map((entry) => ({
    documentId: entry.document.id,
    tenantId: entry.document.tenantId,
    indexName: entry.document.indexName,
    title: entry.document.title,
    snippet: buildSnippet(entry.document, entry.matchedTerms),
    rrfScore: Number(entry.rrfScore.toFixed(8)),
    bm25Score: entry.bm25Score,
    vectorScore: entry.vectorScore,
    lexicalRank: entry.lexicalRank,
    vectorRank: entry.vectorRank,
    matchedTerms: entry.matchedTerms,
  }));
}

export class InMemoryQuantizedAnnBackend implements VectorSearchBackend {
  private available = true;
  private failureReason = "Vector backend unavailable";

  public setAvailable(available: boolean, reason?: string): void {
    this.available = available;
    if (reason !== undefined) {
      this.failureReason = reason;
    }
  }

  public isAvailable(): boolean {
    return this.available;
  }

  public async searchQuantizedAnn(
    tenantId: string,
    indexName: string,
    queryVector: readonly number[],
    documents: readonly SearchDocument[],
    topK: number
  ): Promise<readonly VectorScoredDoc[]> {
    if (!this.available) {
      throw new Error(this.failureReason);
    }

    const quantizedQuery = quantizeVectorInt8(queryVector);
    const scored: Array<{
      readonly document: SearchDocument;
      readonly vectorScore: number;
    }> = [];

    for (const doc of documents) {
      if (doc.tenantId !== tenantId || doc.indexName !== indexName) {
        continue;
      }
      const docVector =
        doc.quantizedVector ?? (doc.embedding !== undefined ? quantizeVectorInt8(doc.embedding) : null);
      if (docVector === null || docVector.length !== quantizedQuery.length) {
        continue;
      }
      const similarity = cosineSimilarity(quantizedQuery, docVector);
      if (similarity > 0) {
        scored.push({
          document: doc,
          vectorScore: Number(similarity.toFixed(6)),
        });
      }
    }

    scored.sort((left, right) => {
      if (right.vectorScore !== left.vectorScore) {
        return right.vectorScore - left.vectorScore;
      }
      return left.document.id.localeCompare(right.document.id);
    });

    return scored.slice(0, topK).map((entry, idx) => ({
      document: entry.document,
      vectorScore: entry.vectorScore,
      rank: idx + 1,
    }));
  }
}

export class InMemorySyncCheckpointStore implements SyncCheckpointStore {
  private readonly checkpoints = new Map<string, SearchSyncCheckpoint>();

  private key(tenantId: string, indexName: string): string {
    return `${tenantId}::${indexName}`;
  }

  public getCheckpoint(tenantId: string, indexName: string): SearchSyncCheckpoint | null {
    return this.checkpoints.get(this.key(tenantId, indexName)) ?? null;
  }

  public upsertCheckpoint(checkpoint: SearchSyncCheckpoint): SearchSyncCheckpoint {
    this.checkpoints.set(this.key(checkpoint.tenantId, checkpoint.indexName), checkpoint);
    return checkpoint;
  }

  public listCheckpointsByTenant(tenantId: string): readonly SearchSyncCheckpoint[] {
    const result: SearchSyncCheckpoint[] = [];
    for (const checkpoint of this.checkpoints.values()) {
      if (checkpoint.tenantId === tenantId) {
        result.push(checkpoint);
      }
    }
    return result.toSorted((a, b) => a.indexName.localeCompare(b.indexName));
  }
}

export class InMemoryCloudEventSink implements CloudEventSink {
  private readonly events: HybridSearchCloudEvent[] = [];

  public emit(event: HybridSearchCloudEvent): void {
    this.events.push(event);
  }

  public listEvents(): readonly HybridSearchCloudEvent[] {
    return [...this.events];
  }
}

export class R24HybridSearchAdapter {
  private readonly documentsByPartition = new Map<string, Map<string, SearchDocument>>();
  private readonly queryCache = new Map<string, readonly HybridSearchHit[]>();
  private readonly vectorBackend: VectorSearchBackend;
  private readonly checkpointStore: SyncCheckpointStore;
  private readonly cloudEventSink: CloudEventSink;

  public constructor(deps?: {
    readonly vectorBackend?: VectorSearchBackend;
    readonly checkpointStore?: SyncCheckpointStore;
    readonly cloudEventSink?: CloudEventSink;
  }) {
    this.vectorBackend = deps?.vectorBackend ?? new InMemoryQuantizedAnnBackend();
    this.checkpointStore = deps?.checkpointStore ?? new InMemorySyncCheckpointStore();
    this.cloudEventSink = deps?.cloudEventSink ?? new InMemoryCloudEventSink();
  }

  private partitionKey(tenantId: string, indexName: string): string {
    return `${tenantId}::${indexName}`;
  }

  private cacheKey(tenantId: string, indexName: string, query: string): string {
    const normalizedQuery = tokenize(query).join(" ");
    return `${tenantId}::${indexName}::${normalizedQuery}`;
  }

  public isVectorBackendAvailable(): boolean {
    return this.vectorBackend.isAvailable();
  }

  public upsertDocuments(
    tenantId: string,
    indexName: string,
    documents: readonly SearchDocument[],
    sequenceNumber?: number
  ): SearchSyncCheckpoint {
    const partKey = this.partitionKey(tenantId, indexName);
    let partition = this.documentsByPartition.get(partKey);
    if (partition === undefined) {
      partition = new Map<string, SearchDocument>();
      this.documentsByPartition.set(partKey, partition);
    }

    let vectorDimension = 0;
    for (const doc of documents) {
      if (doc.tenantId !== tenantId) {
        throw new Error(`Cross-tenant document '${doc.id}' rejected for tenant '${tenantId}'.`);
      }
      const quantizedVector =
        doc.quantizedVector ?? (doc.embedding !== undefined ? quantizeVectorInt8(doc.embedding) : undefined);
      if (quantizedVector !== undefined && quantizedVector.length > 0) {
        vectorDimension = quantizedVector.length;
      }
      const storedDoc: SearchDocument = {
        ...doc,
        indexName,
        ...(quantizedVector !== undefined ? { quantizedVector } : {}),
      };
      partition.set(doc.id, storedDoc);
    }

    const existing = this.checkpointStore.getCheckpoint(tenantId, indexName);
    const nextSequence = sequenceNumber ?? (existing !== null ? existing.lastSyncedSequence + 1 : 1);
    const resolvedDim = vectorDimension > 0 ? vectorDimension : (existing?.vectorDimension ?? 0);

    const checkpoint: SearchSyncCheckpoint = {
      table: SYNC_CHECKPOINT_TABLE,
      checkpointId: `chk_${tenantId}_${indexName}_${nextSequence}`,
      tenantId,
      indexName,
      lastSyncedSequence: nextSequence,
      documentCount: partition.size,
      vectorDimension: resolvedDim,
      quantizationBits: 8,
      status: "synced",
      updatedAt: new Date().toISOString(),
    };

    return this.checkpointStore.upsertCheckpoint(checkpoint);
  }

  public getTenantDocuments(
    tenantId: string,
    indexName: string,
    filters?: Readonly<Record<string, string>>
  ): readonly SearchDocument[] {
    const partition = this.documentsByPartition.get(this.partitionKey(tenantId, indexName));
    if (partition === undefined) {
      return [];
    }
    const docs = Array.from(partition.values()).filter((doc) => doc.tenantId === tenantId);
    if (filters === undefined) {
      return docs;
    }
    const filterEntries = Object.entries(filters);
    if (filterEntries.length === 0) {
      return docs;
    }
    return docs.filter((doc) => {
      for (const [key, expected] of filterEntries) {
        if (key === "tag") {
          if (!doc.tags.includes(expected)) {
            return false;
          }
          continue;
        }
        const metaValue = doc.metadata?.[key];
        if (metaValue === undefined || String(metaValue) !== expected) {
          return false;
        }
      }
      return true;
    });
  }

  public lexicalSearch(
    tenantId: string,
    indexName: string,
    query: string,
    topK: number,
    filters?: Readonly<Record<string, string>>
  ): readonly LexicalScoredDoc[] {
    const candidates = this.getTenantDocuments(tenantId, indexName, filters);
    return computeBm25Scores(query, candidates).slice(0, topK);
  }

  public async vectorSearch(
    tenantId: string,
    indexName: string,
    queryVector: readonly number[],
    topK: number,
    filters?: Readonly<Record<string, string>>
  ): Promise<readonly VectorScoredDoc[]> {
    const candidates = this.getTenantDocuments(tenantId, indexName, filters);
    return this.vectorBackend.searchQuantizedAnn(tenantId, indexName, queryVector, candidates, topK);
  }

  public getCachedHits(
    tenantId: string,
    indexName: string,
    query: string
  ): readonly HybridSearchHit[] | null {
    const cached = this.queryCache.get(this.cacheKey(tenantId, indexName, query));
    if (cached === undefined) {
      return null;
    }
    return cached.filter((hit) => hit.tenantId === tenantId);
  }

  public setCachedHits(
    tenantId: string,
    indexName: string,
    query: string,
    hits: readonly HybridSearchHit[]
  ): void {
    const tenantSafeHits = hits.filter((hit) => hit.tenantId === tenantId);
    if (tenantSafeHits.length > 0) {
      this.queryCache.set(this.cacheKey(tenantId, indexName, query), tenantSafeHits);
    }
  }

  public getCheckpoint(tenantId: string, indexName: string): SearchSyncCheckpoint | null {
    return this.checkpointStore.getCheckpoint(tenantId, indexName);
  }

  public listCheckpoints(tenantId: string): readonly SearchSyncCheckpoint[] {
    return this.checkpointStore.listCheckpointsByTenant(tenantId);
  }

  public emitCloudEvent(event: HybridSearchCloudEvent): void {
    this.cloudEventSink.emit(event);
  }

  public getEmittedCloudEvents(): readonly HybridSearchCloudEvent[] {
    return this.cloudEventSink.listEvents();
  }
}
