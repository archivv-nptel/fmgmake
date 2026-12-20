import { sha256Hex } from "../crypto";
import { type SearchHybridQueryInput, type SearchIndexDocumentInput } from "./schemas";

export const F14_CLOUDEVENT_TYPE = "com.meridian.r22.r24_hybrid_lexical_vector_search_adapter.v1";

export interface SearchSyncCheckpointRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly indexName: string;
  readonly cursorToken: string;
  readonly docsIndexed: number;
  readonly vectorDim: number;
  readonly rrfK: number;
  readonly status: string;
  readonly updatedAt: Date;
}

export interface SearchDocumentRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly indexName: string;
  readonly externalDocId: string;
  readonly title: string;
  readonly content: string;
  readonly embeddingJson: string;
  readonly metadataJson: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SearchHybridRepository {
  upsertDocument(
    data: Omit<SearchDocumentRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<SearchDocumentRecord>;
  listDocuments(tenantId: string, indexName: string): Promise<SearchDocumentRecord[]>;
  deleteDocument(tenantId: string, indexName: string, externalDocId: string): Promise<boolean>;
  upsertCheckpoint(
    data: Omit<SearchSyncCheckpointRecord, "id" | "updatedAt">
  ): Promise<SearchSyncCheckpointRecord>;
  listCheckpoints(tenantId: string): Promise<SearchSyncCheckpointRecord[]>;
}

export interface HybridSearchHit {
  readonly externalDocId: string;
  readonly title: string;
  readonly bm25Score: number;
  readonly vectorScore: number;
  readonly rrfScore: number;
  readonly mode: "hybrid_rrf" | "lexical_fallback";
}

function hashTrigram(trigram: string): number {
  let hash = 2166136261;
  for (let i = 0; i < trigram.length; i += 1) {
    hash ^= trigram.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function computeDeterministicEmbedding(text: string, dim = 8): number[] {
  const safeDim = Math.floor(dim);
  if (safeDim <= 0) {
    return [];
  }
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const vec = new Array<number>(safeDim).fill(0);
  if (normalized.length === 0) {
    return vec;
  }

  const padded = `  ${normalized}  `;
  for (let i = 0; i <= padded.length - 3; i += 1) {
    const hash = hashTrigram(padded.slice(i, i + 3));
    const bucket = hash % safeDim;
    const sign = ((hash >>> 8) & 1) === 0 ? 1 : -1;
    vec[bucket] += sign;
  }

  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0));
  if (norm === 0) {
    return vec;
  }
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function computeBm25Score(queryTokens: string[], docTokens: string[], avgDocLen: number): number {
  if (queryTokens.length === 0 || docTokens.length === 0) {
    return 0;
  }
  const k1 = 1.5;
  const b = 0.75;
  const freq = new Map<string, number>();
  for (const token of docTokens) {
    freq.set(token, (freq.get(token) ?? 0) + 1);
  }
  let score = 0;
  for (const q of queryTokens) {
    const tf = freq.get(q) ?? 0;
    if (tf > 0) {
      const denom = tf + k1 * (1 - b + b * (docTokens.length / Math.max(1, avgDocLen)));
      score += (tf * (k1 + 1)) / denom;
    }
  }
  return Number(score.toFixed(6));
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : Number((dot / denom).toFixed(6));
}

function parseEmbedding(raw: string): number[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    }
  } catch {
    return [];
  }
  return [];
}

export class ProductionHybridSearchService {
  private readonly degradedTenants = new Set<string>();

  constructor(private readonly repo: SearchHybridRepository) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async indexDocument(
    tenantId: string,
    input: SearchIndexDocumentInput
  ): Promise<{
    document: SearchDocumentRecord;
    checkpoint: SearchSyncCheckpointRecord;
    cloudEvent: Record<string, unknown>;
  }> {
    const document = await this.repo.upsertDocument({
      tenantId,
      indexName: input.indexName,
      externalDocId: input.externalDocId,
      title: input.title,
      content: input.content,
      embeddingJson: JSON.stringify(input.embedding),
      metadataJson: JSON.stringify(input.metadata),
    });

    const allDocs = await this.repo.listDocuments(tenantId, input.indexName);
    const cursorToken = await sha256Hex(
      `${tenantId}:${input.indexName}:${allDocs.length}:${input.externalDocId}`
    );
    const checkpoint = await this.repo.upsertCheckpoint({
      tenantId,
      indexName: input.indexName,
      cursorToken: cursorToken.slice(0, 24),
      docsIndexed: allDocs.length,
      vectorDim: input.embedding.length,
      rrfK: 60,
      status: this.isDegraded(tenantId) ? "degraded_lexical_only" : "synced",
    });

    const cloudEvent = {
      specversion: "1.0",
      id: `ce-f14-${cursorToken.slice(0, 16)}`,
      source: "urn:fmgmake:r24-hybrid-search",
      type: F14_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${input.indexName}/${input.externalDocId}`,
      time: document.updatedAt.toISOString(),
      data: { tenantId, indexName: input.indexName, docsIndexed: checkpoint.docsIndexed },
    };

    return { document, checkpoint, cloudEvent };
  }

  async hybridSearch(
    tenantId: string,
    input: SearchHybridQueryInput
  ): Promise<{ mode: "hybrid_rrf" | "lexical_fallback"; degraded: boolean; hits: HybridSearchHit[] }> {
    const docs = await this.repo.listDocuments(tenantId, input.indexName);
    const degraded = this.isDegraded(tenantId);
    const queryEmbedding = degraded
      ? undefined
      : (input.queryEmbedding ?? computeDeterministicEmbedding(input.queryText, 8));
    const mode: "hybrid_rrf" | "lexical_fallback" = degraded ? "lexical_fallback" : "hybrid_rrf";

    if (docs.length === 0) {
      return { mode, degraded, hits: [] };
    }

    const queryTokens = tokenize(input.queryText);
    const tokenizedDocs = docs.map((doc) => ({
      doc,
      tokens: tokenize(`${doc.title} ${doc.content}`),
      embedding: parseEmbedding(doc.embeddingJson),
    }));
    const avgDocLen =
      tokenizedDocs.reduce((sum, item) => sum + item.tokens.length, 0) / Math.max(1, tokenizedDocs.length);

    const scored = tokenizedDocs.map((item) => ({
      doc: item.doc,
      bm25Score: computeBm25Score(queryTokens, item.tokens, avgDocLen),
      vectorScore: queryEmbedding ? cosineSimilarity(queryEmbedding, item.embedding) : 0,
    }));

    const lexicalRank = [...scored].sort((a, b) => b.bm25Score - a.bm25Score);
    const vectorRank = [...scored].sort((a, b) => b.vectorScore - a.vectorScore);

    const lexicalIndex = new Map<string, number>();
    lexicalRank.forEach((item, idx) => lexicalIndex.set(item.doc.externalDocId, idx + 1));

    const vectorIndex = new Map<string, number>();
    vectorRank.forEach((item, idx) => vectorIndex.set(item.doc.externalDocId, idx + 1));

    const hits: HybridSearchHit[] = scored
      .map((item) => {
        const lRank = lexicalIndex.get(item.doc.externalDocId) ?? docs.length;
        const vRank = vectorIndex.get(item.doc.externalDocId) ?? docs.length;
        const rrfScore = degraded
          ? Number((1 / (input.rrfK + lRank)).toFixed(6))
          : Number((1 / (input.rrfK + lRank) + 1 / (input.rrfK + vRank)).toFixed(6));
        return {
          externalDocId: item.doc.externalDocId,
          title: item.doc.title,
          bm25Score: item.bm25Score,
          vectorScore: item.vectorScore,
          rrfScore,
          mode,
        };
      })
      .sort((a, b) => b.rrfScore - a.rrfScore || b.bm25Score - a.bm25Score)
      .slice(0, input.topK);

    return { mode, degraded, hits };
  }

  async getDocumentById(tenantId: string, id: string): Promise<SearchDocumentRecord | null> {
    const checkpoints = await this.repo.listCheckpoints(tenantId);
    for (const checkpoint of checkpoints) {
      const docs = await this.repo.listDocuments(tenantId, checkpoint.indexName);
      const found = docs.find((doc) => doc.id === id);
      if (found) {
        return found;
      }
    }
    return null;
  }

  async listCheckpoints(
    tenantId: string
  ): Promise<{ degraded: boolean; checkpoints: SearchSyncCheckpointRecord[] }> {
    const checkpoints = await this.repo.listCheckpoints(tenantId);
    return { degraded: this.isDegraded(tenantId), checkpoints };
  }

  async deleteDocument(tenantId: string, indexName: string, externalDocId: string): Promise<boolean> {
    return this.repo.deleteDocument(tenantId, indexName, externalDocId);
  }
}
