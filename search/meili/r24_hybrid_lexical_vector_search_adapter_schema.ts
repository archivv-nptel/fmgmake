export const FEATURE_ID = "R22-F14" as const;
export const FEATURE_NAME = "R24 Hybrid Lexical-Vector Search Adapter" as const;
export const CONTRACT_ID = "OWN-07" as const;
export const CONTRACT_VERSION = "contracts.search.hybrid.http.v1" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.r24_hybrid_lexical_vector_search_adapter.v1" as const;
export const CLOUD_EVENT_SPEC_VERSION = "1.0" as const;
export const CLOUD_EVENT_SOURCE = "/meridian/r22/search/r24-hybrid-lexical-vector-search-adapter" as const;
export const SYNC_CHECKPOINT_TABLE = "fmgmake_search_sync_checkpoints_f14" as const;
export const OWNER_CODE = "R24" as const;
export const TIER_CODE = "Pro L1" as const;
export const ARCH_PATTERN = "THIN-ADAPTER" as const;

export const SLA_P95_BUDGET_MS = 45 as const;
export const DEFAULT_RRF_K = 60 as const;
export const DEFAULT_TOP_K = 10 as const;
export const MAX_TOP_K = 100 as const;
export const DEFAULT_BM25_K1 = 1.2 as const;
export const DEFAULT_BM25_B = 0.75 as const;

export type SearchMode = "hybrid" | "lexical_only" | "cached_fallback";
export type VectorBackendStatus = "healthy" | "degraded" | "unavailable";
export type SyncCheckpointStatus = "idle" | "syncing" | "synced" | "failed";

export interface SearchDocument {
  readonly id: string;
  readonly tenantId: string;
  readonly indexName: string;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly embedding?: readonly number[];
  readonly quantizedVector?: readonly number[];
  readonly updatedAt: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface SearchSyncCheckpoint {
  readonly table: typeof SYNC_CHECKPOINT_TABLE;
  readonly checkpointId: string;
  readonly tenantId: string;
  readonly indexName: string;
  readonly lastSyncedSequence: number;
  readonly documentCount: number;
  readonly vectorDimension: number;
  readonly quantizationBits: 8 | 16 | 32;
  readonly status: SyncCheckpointStatus;
  readonly updatedAt: string;
}

export interface HybridSearchRequest {
  readonly tenantId: string;
  readonly indexName: string;
  readonly query: string;
  readonly queryVector?: readonly number[];
  readonly topK?: number;
  readonly rrfK?: number;
  readonly lexicalWeight?: number;
  readonly vectorWeight?: number;
  readonly filters?: Readonly<Record<string, string>>;
  readonly allowCachedFallback?: boolean;
  readonly correlationId?: string;
}

export interface UpsertIndexRequest {
  readonly action: "upsert";
  readonly tenantId: string;
  readonly indexName: string;
  readonly documents: readonly SearchDocument[];
  readonly sequenceNumber?: number;
  readonly correlationId?: string;
}

export interface HybridSearchHit {
  readonly documentId: string;
  readonly tenantId: string;
  readonly indexName: string;
  readonly title: string;
  readonly snippet: string;
  readonly rrfScore: number;
  readonly bm25Score: number;
  readonly vectorScore: number;
  readonly lexicalRank: number | null;
  readonly vectorRank: number | null;
  readonly matchedTerms: readonly string[];
}

export interface SlaTelemetry {
  readonly latencyMs: number;
  readonly p95LatencyMs: number;
  readonly p95BudgetMs: typeof SLA_P95_BUDGET_MS;
  readonly withinSla: boolean;
  readonly sampleCount: number;
}

export interface HybridSearchCloudEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contractId: typeof CONTRACT_ID;
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly tenantId: string;
  readonly indexName: string;
  readonly mode: SearchMode;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly hitCount: number;
  readonly latencyMs: number;
  readonly p95LatencyMs: number;
  readonly withinSla: boolean;
  readonly correlationId: string;
}

export interface HybridSearchCloudEvent {
  readonly specversion: typeof CLOUD_EVENT_SPEC_VERSION;
  readonly id: string;
  readonly source: typeof CLOUD_EVENT_SOURCE;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: HybridSearchCloudEventData;
}

export interface HybridSearchResponse {
  readonly contractId: typeof CONTRACT_ID;
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly featureId: typeof FEATURE_ID;
  readonly tenantId: string;
  readonly indexName: string;
  readonly mode: SearchMode;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly vectorBackendStatus: VectorBackendStatus;
  readonly hits: readonly HybridSearchHit[];
  readonly totalCandidates: number;
  readonly sla: SlaTelemetry;
  readonly checkpoint: SearchSyncCheckpoint | null;
  readonly cloudEvent: HybridSearchCloudEvent;
}

export interface AdapterStatusResponse {
  readonly contractId: typeof CONTRACT_ID;
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly featureId: typeof FEATURE_ID;
  readonly featureName: typeof FEATURE_NAME;
  readonly owner: typeof OWNER_CODE;
  readonly tier: typeof TIER_CODE;
  readonly architecturePattern: typeof ARCH_PATTERN;
  readonly checkpointTable: typeof SYNC_CHECKPOINT_TABLE;
  readonly cloudEventType: typeof CLOUD_EVENT_TYPE;
  readonly tenantId: string;
  readonly vectorBackendStatus: VectorBackendStatus;
  readonly sla: SlaTelemetry;
  readonly checkpoints: readonly SearchSyncCheckpoint[];
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNumberArray(value: unknown): value is readonly number[] {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }
  return value.every((item): item is number => typeof item === "number" && Number.isFinite(item));
}

function isStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every((item): item is string => typeof item === "string");
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  if (!isPlainObject(value)) {
    return false;
  }
  return Object.values(value).every((entry) => typeof entry === "string");
}

function isPrimitiveRecord(value: unknown): value is Readonly<Record<string, string | number | boolean>> {
  if (!isPlainObject(value)) {
    return false;
  }
  return Object.values(value).every(
    (entry) =>
      typeof entry === "string" ||
      (typeof entry === "number" && Number.isFinite(entry)) ||
      typeof entry === "boolean"
  );
}

export function validateSearchDocument(input: unknown): ValidationResult<SearchDocument> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["Document must be a JSON object."] };
  }

  const errors: string[] = [];
  const rawId = input["id"];
  const rawTenantId = input["tenantId"];
  const rawIndexName = input["indexName"];
  const rawTitle = input["title"];
  const rawBody = input["body"];

  if (!isNonEmptyString(rawId)) {
    errors.push("Document field 'id' must be a non-empty string.");
  }
  if (!isNonEmptyString(rawTenantId)) {
    errors.push("Document field 'tenantId' must be a non-empty string.");
  }
  if (!isNonEmptyString(rawIndexName)) {
    errors.push("Document field 'indexName' must be a non-empty string.");
  }
  if (!isNonEmptyString(rawTitle)) {
    errors.push("Document field 'title' must be a non-empty string.");
  }
  if (typeof rawBody !== "string") {
    errors.push("Document field 'body' must be a string.");
  }

  const rawTags = input["tags"];
  const tags: readonly string[] = rawTags === undefined ? [] : isStringArray(rawTags) ? rawTags : [];
  if (rawTags !== undefined && !isStringArray(rawTags)) {
    errors.push("Document field 'tags' must be an array of strings.");
  }

  const rawEmbedding = input["embedding"];
  const embedding: readonly number[] | undefined =
    rawEmbedding !== undefined && isFiniteNumberArray(rawEmbedding) ? rawEmbedding : undefined;
  if (rawEmbedding !== undefined && embedding === undefined) {
    errors.push("Document field 'embedding' must be a non-empty array of finite numbers.");
  }

  const rawQuantized = input["quantizedVector"];
  const quantizedVector: readonly number[] | undefined =
    rawQuantized !== undefined && isFiniteNumberArray(rawQuantized) ? rawQuantized : undefined;
  if (rawQuantized !== undefined && quantizedVector === undefined) {
    errors.push("Document field 'quantizedVector' must be a non-empty array of finite numbers.");
  }

  const rawMetadata = input["metadata"];
  const metadata: Readonly<Record<string, string | number | boolean>> | undefined =
    rawMetadata !== undefined && isPrimitiveRecord(rawMetadata) ? rawMetadata : undefined;
  if (rawMetadata !== undefined && metadata === undefined) {
    errors.push("Document field 'metadata' must be a record of string, number, or boolean values.");
  }

  if (
    errors.length > 0 ||
    !isNonEmptyString(rawId) ||
    !isNonEmptyString(rawTenantId) ||
    !isNonEmptyString(rawIndexName) ||
    !isNonEmptyString(rawTitle) ||
    typeof rawBody !== "string"
  ) {
    return { ok: false, errors };
  }

  const updatedAtRaw = input["updatedAt"];
  const updatedAt = isNonEmptyString(updatedAtRaw) ? updatedAtRaw : new Date().toISOString();

  const document: SearchDocument = {
    id: rawId.trim(),
    tenantId: rawTenantId.trim(),
    indexName: rawIndexName.trim(),
    title: rawTitle.trim(),
    body: rawBody,
    tags,
    ...(embedding !== undefined ? { embedding } : {}),
    ...(quantizedVector !== undefined ? { quantizedVector } : {}),
    updatedAt,
    ...(metadata !== undefined ? { metadata } : {}),
  };

  return { ok: true, value: document };
}

export function validateHybridSearchRequest(input: unknown): ValidationResult<HybridSearchRequest> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["Search request must be a JSON object."] };
  }

  const errors: string[] = [];
  const rawTenantId = input["tenantId"];
  const rawIndexName = input["indexName"];
  const rawQuery = input["query"];

  if (!isNonEmptyString(rawTenantId)) {
    errors.push("Field 'tenantId' must be a non-empty string.");
  }
  if (!isNonEmptyString(rawIndexName)) {
    errors.push("Field 'indexName' must be a non-empty string.");
  }
  if (!isNonEmptyString(rawQuery)) {
    errors.push("Field 'query' must be a non-empty string.");
  }

  const rawQueryVector = input["queryVector"];
  const queryVector: readonly number[] | undefined =
    rawQueryVector !== undefined && isFiniteNumberArray(rawQueryVector) ? rawQueryVector : undefined;
  if (rawQueryVector !== undefined && queryVector === undefined) {
    errors.push("Field 'queryVector' must be a non-empty array of finite numbers.");
  }

  const rawTopK = input["topK"];
  const topK: number | undefined =
    typeof rawTopK === "number" && Number.isInteger(rawTopK) && rawTopK >= 1 && rawTopK <= MAX_TOP_K
      ? rawTopK
      : undefined;
  if (rawTopK !== undefined && topK === undefined) {
    errors.push(`Field 'topK' must be an integer between 1 and ${MAX_TOP_K}.`);
  }

  const rawRrfK = input["rrfK"];
  const rrfK: number | undefined =
    typeof rawRrfK === "number" && Number.isFinite(rawRrfK) && rawRrfK > 0 ? rawRrfK : undefined;
  if (rawRrfK !== undefined && rrfK === undefined) {
    errors.push("Field 'rrfK' must be a positive finite number.");
  }

  const rawLexicalWeight = input["lexicalWeight"];
  const lexicalWeight: number | undefined =
    typeof rawLexicalWeight === "number" && Number.isFinite(rawLexicalWeight) && rawLexicalWeight >= 0
      ? rawLexicalWeight
      : undefined;
  if (rawLexicalWeight !== undefined && lexicalWeight === undefined) {
    errors.push("Field 'lexicalWeight' must be a non-negative finite number.");
  }

  const rawVectorWeight = input["vectorWeight"];
  const vectorWeight: number | undefined =
    typeof rawVectorWeight === "number" && Number.isFinite(rawVectorWeight) && rawVectorWeight >= 0
      ? rawVectorWeight
      : undefined;
  if (rawVectorWeight !== undefined && vectorWeight === undefined) {
    errors.push("Field 'vectorWeight' must be a non-negative finite number.");
  }

  const rawFilters = input["filters"];
  const filters: Readonly<Record<string, string>> | undefined =
    rawFilters !== undefined && isStringRecord(rawFilters) ? rawFilters : undefined;
  if (rawFilters !== undefined && filters === undefined) {
    errors.push("Field 'filters' must be a record of string values.");
  }

  const rawAllowCachedFallback = input["allowCachedFallback"];
  const allowCachedFallback: boolean | undefined =
    typeof rawAllowCachedFallback === "boolean" ? rawAllowCachedFallback : undefined;
  if (rawAllowCachedFallback !== undefined && allowCachedFallback === undefined) {
    errors.push("Field 'allowCachedFallback' must be a boolean.");
  }

  const rawCorrelationId = input["correlationId"];
  const correlationId: string | undefined = isNonEmptyString(rawCorrelationId)
    ? rawCorrelationId.trim()
    : undefined;
  if (rawCorrelationId !== undefined && correlationId === undefined) {
    errors.push("Field 'correlationId' must be a non-empty string.");
  }

  if (
    errors.length > 0 ||
    !isNonEmptyString(rawTenantId) ||
    !isNonEmptyString(rawIndexName) ||
    !isNonEmptyString(rawQuery)
  ) {
    return { ok: false, errors };
  }

  const value: HybridSearchRequest = {
    tenantId: rawTenantId.trim(),
    indexName: rawIndexName.trim(),
    query: rawQuery.trim(),
    ...(queryVector !== undefined ? { queryVector } : {}),
    ...(topK !== undefined ? { topK } : {}),
    ...(rrfK !== undefined ? { rrfK } : {}),
    ...(lexicalWeight !== undefined ? { lexicalWeight } : {}),
    ...(vectorWeight !== undefined ? { vectorWeight } : {}),
    ...(filters !== undefined ? { filters } : {}),
    ...(allowCachedFallback !== undefined ? { allowCachedFallback } : {}),
    ...(correlationId !== undefined ? { correlationId } : {}),
  };

  return { ok: true, value };
}

export function validateUpsertIndexRequest(input: unknown): ValidationResult<UpsertIndexRequest> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["Upsert request must be a JSON object."] };
  }

  const errors: string[] = [];
  const rawTenantId = input["tenantId"];
  const rawIndexName = input["indexName"];

  if (input["action"] !== "upsert") {
    errors.push("Field 'action' must be 'upsert'.");
  }
  if (!isNonEmptyString(rawTenantId)) {
    errors.push("Field 'tenantId' must be a non-empty string.");
  }
  if (!isNonEmptyString(rawIndexName)) {
    errors.push("Field 'indexName' must be a non-empty string.");
  }

  const rawDocuments = input["documents"];
  const validDocuments: SearchDocument[] = [];
  if (!Array.isArray(rawDocuments) || rawDocuments.length === 0) {
    errors.push("Field 'documents' must be a non-empty array.");
  } else {
    for (let idx = 0; idx < rawDocuments.length; idx += 1) {
      const docResult = validateSearchDocument(rawDocuments[idx]);
      if (!docResult.ok) {
        for (const err of docResult.errors) {
          errors.push(`documents[${idx}]: ${err}`);
        }
      } else {
        validDocuments.push(docResult.value);
      }
    }
  }

  const rawSeq = input["sequenceNumber"];
  const sequenceNumber: number | undefined =
    typeof rawSeq === "number" && Number.isInteger(rawSeq) && rawSeq >= 0 ? rawSeq : undefined;
  if (rawSeq !== undefined && sequenceNumber === undefined) {
    errors.push("Field 'sequenceNumber' must be a non-negative integer.");
  }

  const rawCorrelationId = input["correlationId"];
  const correlationId: string | undefined = isNonEmptyString(rawCorrelationId)
    ? rawCorrelationId.trim()
    : undefined;
  if (rawCorrelationId !== undefined && correlationId === undefined) {
    errors.push("Field 'correlationId' must be a non-empty string.");
  }

  if (errors.length > 0 || !isNonEmptyString(rawTenantId) || !isNonEmptyString(rawIndexName)) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      action: "upsert",
      tenantId: rawTenantId.trim(),
      indexName: rawIndexName.trim(),
      documents: validDocuments,
      ...(sequenceNumber !== undefined ? { sequenceNumber } : {}),
      ...(correlationId !== undefined ? { correlationId } : {}),
    },
  };
}

export function createHybridSearchCloudEvent(params: {
  readonly eventId: string;
  readonly timestamp: string;
  readonly data: HybridSearchCloudEventData;
}): HybridSearchCloudEvent {
  return {
    specversion: CLOUD_EVENT_SPEC_VERSION,
    id: params.eventId,
    source: CLOUD_EVENT_SOURCE,
    type: CLOUD_EVENT_TYPE,
    subject: `tenant/${params.data.tenantId}/index/${params.data.indexName}`,
    time: params.timestamp,
    datacontenttype: "application/json",
    data: params.data,
  };
}
