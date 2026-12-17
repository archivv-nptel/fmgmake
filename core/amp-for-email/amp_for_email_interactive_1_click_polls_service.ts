import {
  AmpForEmailFederationAdapter,
  type IndexedPollDocument,
  type PoolCircuitState,
  type SourceFetchResult,
} from "./amp_for_email_interactive_1_click_polls_adapter";
import {
  type AmpPollQueryRequest,
  AmpPollQueryRequestSchema,
  type F06CloudEvent,
  F06CloudEventSchema,
  type F06StateRecord,
  F06StateRecordSchema,
  type F06StateStatus,
  F06_CLOUDEVENT_SOURCE,
  F06_CLOUDEVENT_TYPE,
  F06_CONTRACT_VERSION,
  F06_DEFAULT_PAGE_LIMIT,
  F06_ENTITY_NAME,
  F06_FEATURE_ID,
  F06_MAX_PAGE_LIMIT,
  type FusedPollDocument,
  InvalidCursorError,
  type MemoryCeilingTelemetry,
  type QueryExecutionPlan,
  type RrfSourceInput,
  assertValidOpenMlsContext,
  buildCostBasedQueryPlan,
  canonicalJsonStringify,
  computeAuditChecksum,
  computeReciprocalRankFusion,
  decodePaginationCursor,
  encodePaginationCursor,
  evaluateMemoryCeiling,
  sha256Hex,
} from "./amp_for_email_interactive_1_click_polls_schema";

export class SchemaValidationError extends Error {
  public readonly code = "SCHEMA_VALIDATION_FAILED" as const;
  public readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Payload failed ${F06_CONTRACT_VERSION} schema validation`);
    this.name = "SchemaValidationError";
    this.issues = issues;
  }
}

export class IdempotencyConflictError extends Error {
  public readonly code = "IDEMPOTENCY_KEY_CONFLICT" as const;

  constructor(message: string) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

export class TenantIsolationError extends Error {
  public readonly code = "TENANT_ISOLATION_VIOLATION" as const;

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export class ChecksumMismatchError extends Error {
  public readonly code = "AUDIT_CHECKSUM_MISMATCH" as const;

  constructor(message: string) {
    super(message);
    this.name = "ChecksumMismatchError";
  }
}

export class QueryNotFoundError extends Error {
  public readonly code = "QUERY_NOT_FOUND" as const;

  constructor(queryId: string) {
    super(`Federated poll query not found: ${queryId}`);
    this.name = "QueryNotFoundError";
  }
}

export interface ProgressFrame {
  readonly stage: F06StateStatus;
  readonly timestampMs: number;
  readonly detail: string;
}

export interface FederatedPollQueryResult {
  readonly featureId: typeof F06_FEATURE_ID;
  readonly contractVersion: typeof F06_CONTRACT_VERSION;
  readonly entityName: typeof F06_ENTITY_NAME;
  readonly queryId: string;
  readonly tenantId: string;
  readonly pollId: string;
  readonly status: F06StateStatus;
  readonly idempotentReplay: boolean;
  readonly degradedFallback: boolean;
  readonly fallbackReasons: readonly string[];
  readonly plan: QueryExecutionPlan;
  readonly memoryGuard: MemoryCeilingTelemetry;
  readonly items: readonly FusedPollDocument[];
  readonly pagination: {
    readonly totalMatched: number;
    readonly offset: number;
    readonly limit: number;
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
  };
  readonly auditChecksum: string;
  readonly stateTransitions: readonly F06StateRecord[];
  readonly cloudEvent: F06CloudEvent;
  readonly progressFrames: readonly ProgressFrame[];
  readonly latencyMs: number;
}

export interface PaginatedCursorResult {
  readonly featureId: typeof F06_FEATURE_ID;
  readonly contractVersion: typeof F06_CONTRACT_VERSION;
  readonly queryId: string;
  readonly tenantId: string;
  readonly pollId: string;
  readonly items: readonly FusedPollDocument[];
  readonly pagination: {
    readonly totalMatched: number;
    readonly offset: number;
    readonly limit: number;
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
  };
}

interface StoredQuerySnapshot {
  readonly queryId: string;
  readonly tenantId: string;
  readonly pollId: string;
  readonly queryChecksum: string;
  readonly fusedItems: readonly FusedPollDocument[];
}

interface IdempotencyEntry {
  readonly requestDigest: string;
  readonly result: FederatedPollQueryResult;
}

export interface AmpForEmailServiceOptions {
  readonly adapter?: AmpForEmailFederationAdapter;
  readonly nowMs?: () => number;
}

function mergeDocumentsById(
  sourceResults: readonly SourceFetchResult[]
): ReadonlyMap<string, IndexedPollDocument> {
  const merged = new Map<string, IndexedPollDocument>();
  for (const res of sourceResults) {
    for (const [docId, doc] of res.documentsById.entries()) {
      if (!merged.has(docId)) {
        merged.set(docId, doc);
      }
    }
  }
  return merged;
}

function buildFusedDocuments(
  sourceResults: readonly SourceFetchResult[],
  plan: QueryExecutionPlan,
  rrfK: number
): FusedPollDocument[] {
  const weightBySource = new Map(plan.steps.map((s) => [s.source, s.weight]));
  const rrfInputs: RrfSourceInput[] = sourceResults.map((res) => ({
    source: res.source,
    weight: weightBySource.get(res.source) ?? 1,
    items: res.items,
  }));

  const rrfEntries = computeReciprocalRankFusion(rrfInputs, rrfK);
  const docsById = mergeDocumentsById(sourceResults);

  const fused: FusedPollDocument[] = [];
  for (const entry of rrfEntries) {
    const doc = docsById.get(entry.docId);
    if (!doc) {
      continue;
    }
    fused.push({
      docId: doc.docId,
      pollId: doc.pollId,
      optionId: doc.optionId,
      campaignId: doc.campaignId,
      segmentId: doc.segmentId,
      channel: doc.channel,
      verifiedAmp: doc.verifiedAmp,
      locale: doc.locale,
      submittedAtMs: doc.submittedAtMs,
      rrfScore: entry.score,
      sourceRanks: entry.sourceRanks,
    });
  }
  return fused;
}

function slicePageWithCursor(params: {
  readonly fusedItems: readonly FusedPollDocument[];
  readonly offset: number;
  readonly limit: number;
  readonly queryChecksum: string;
}): {
  readonly items: readonly FusedPollDocument[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
} {
  const pageItems = params.fusedItems.slice(params.offset, params.offset + params.limit);
  const nextOffset = params.offset + pageItems.length;
  const hasMore = nextOffset < params.fusedItems.length;
  const lastDocId = pageItems.length > 0 ? pageItems[pageItems.length - 1].docId : "";
  const nextCursor = hasMore
    ? encodePaginationCursor({
        offset: nextOffset,
        limit: params.limit,
        queryChecksum: params.queryChecksum,
        lastDocId,
      })
    : null;

  return { items: pageItems, hasMore, nextCursor };
}

export class AmpForEmailInteractivePollsService {
  private readonly adapter: AmpForEmailFederationAdapter;
  private readonly nowMs: () => number;
  private readonly idempotencyLedger = new Map<string, IdempotencyEntry>();
  private readonly querySnapshots = new Map<string, StoredQuerySnapshot>();
  private readonly stateHistory = new Map<string, F06StateRecord[]>();

  constructor(options: AmpForEmailServiceOptions = {}) {
    this.adapter = options.adapter ?? new AmpForEmailFederationAdapter();
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  public getPoolCircuitState(): PoolCircuitState {
    return this.adapter.getPoolCircuitState();
  }

  public verifyStateRecordChecksum(record: F06StateRecord): boolean {
    const expected = computeAuditChecksum({
      id: record.id,
      tenant_id: record.tenant_id,
      idempotency_key: record.idempotency_key,
      status: record.status,
      payload_json: record.payload_json,
    });
    if (expected !== record.audit_checksum) {
      throw new ChecksumMismatchError(`State record ${record.id} failed SHA-256 audit checksum verification`);
    }
    return true;
  }

  public getStateHistory(tenantId: string, queryId: string): readonly F06StateRecord[] {
    const records = this.stateHistory.get(queryId);
    if (!records || records.length === 0) {
      throw new QueryNotFoundError(queryId);
    }
    if (records[0].tenant_id !== tenantId) {
      throw new TenantIsolationError("Cross-tenant access to state transition ledger denied");
    }
    return records;
  }

  public getPaginatedResults(params: {
    readonly tenantId: string;
    readonly queryId: string;
    readonly cursor?: string;
    readonly limit?: number;
  }): PaginatedCursorResult {
    const snapshot = this.querySnapshots.get(params.queryId);
    if (!snapshot) {
      throw new QueryNotFoundError(params.queryId);
    }
    if (snapshot.tenantId !== params.tenantId) {
      throw new TenantIsolationError("Cross-tenant cursor pagination denied");
    }

    let offset = 0;
    let effectiveLimit = Math.min(Math.max(1, params.limit ?? F06_DEFAULT_PAGE_LIMIT), F06_MAX_PAGE_LIMIT);

    if (params.cursor) {
      const decoded = decodePaginationCursor(params.cursor);
      if (decoded.queryChecksum !== snapshot.queryChecksum) {
        throw new InvalidCursorError("Cursor does not match target query checksum");
      }
      offset = decoded.offset;
      if (params.limit === undefined) {
        effectiveLimit = decoded.limit;
      }
    }

    const page = slicePageWithCursor({
      fusedItems: snapshot.fusedItems,
      offset,
      limit: effectiveLimit,
      queryChecksum: snapshot.queryChecksum,
    });

    return {
      featureId: F06_FEATURE_ID,
      contractVersion: F06_CONTRACT_VERSION,
      queryId: snapshot.queryId,
      tenantId: snapshot.tenantId,
      pollId: snapshot.pollId,
      items: page.items,
      pagination: {
        totalMatched: snapshot.fusedItems.length,
        offset,
        limit: effectiveLimit,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      },
    };
  }

  public async executeFederatedPollQuery(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
  }): Promise<FederatedPollQueryResult> {
    const startMs = this.nowMs();
    const parsed = this.validateRequest(params.rawPayload);
    assertValidOpenMlsContext(parsed.openMls);

    const requestDigest = sha256Hex(canonicalJsonStringify(parsed));
    const ledgerKey = `${params.tenantId}::${params.idempotencyKey}`;
    const existing = this.idempotencyLedger.get(ledgerKey);
    if (existing) {
      if (existing.requestDigest !== requestDigest) {
        throw new IdempotencyConflictError(
          `Idempotency-Key "${params.idempotencyKey}" already used with a different payload`
        );
      }
      return { ...existing.result, idempotentReplay: true };
    }

    const queryId = `qry_f06_${sha256Hex(`${params.tenantId}:${params.idempotencyKey}:${parsed.pollId}`).slice(0, 16)}`;
    const queryChecksum = sha256Hex(
      canonicalJsonStringify({
        tenantId: params.tenantId,
        pollId: parsed.pollId,
        queryText: parsed.queryText,
        sources: parsed.sources,
        predicates: parsed.predicates,
        rrfK: parsed.rrfK,
      })
    ).slice(0, 32);

    let initialOffset = 0;
    if (parsed.cursor) {
      const decoded = decodePaginationCursor(parsed.cursor);
      if (decoded.queryChecksum !== queryChecksum) {
        throw new InvalidCursorError("Cursor does not match query checksum");
      }
      initialOffset = decoded.offset;
    }

    const transitions: F06StateRecord[] = [];
    const progressFrames: ProgressFrame[] = [];

    this.recordTransition({
      transitions,
      progressFrames,
      id: queryId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: "PENDING",
      detail: "Accepted AMP-for-Email federated poll query",
      payload: { pollId: parsed.pollId, sourceCount: parsed.sources.length },
    });

    if (parsed.ingestVotes.length > 0) {
      this.adapter.ingestVotes(params.tenantId, parsed.ingestVotes);
    }

    const rowCounts = this.adapter.getSourceRowCounts(params.tenantId, parsed.pollId, parsed.sources);
    const plan = buildCostBasedQueryPlan({
      pollId: parsed.pollId,
      sources: parsed.sources,
      predicates: parsed.predicates,
      sourceRowCounts: rowCounts,
    });

    this.recordTransition({
      transitions,
      progressFrames,
      id: queryId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: "PLANNING",
      detail: `Planned ${plan.steps.length} federated source steps with ${plan.pushdownPredicateCount} pushed predicates`,
      payload: { planId: plan.planId, totalEstimatedCost: plan.totalEstimatedCost },
    });

    this.recordTransition({
      transitions,
      progressFrames,
      id: queryId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: "FEDERATING",
      detail: "Executing bitmap pre-filtered source scans",
      payload: { sources: plan.steps.map((s) => s.source) },
    });

    const sourceResults = await Promise.all(
      plan.steps.map((step) =>
        this.adapter.fetchAndFilterSource({
          tenantId: params.tenantId,
          pollId: parsed.pollId,
          queryText: parsed.queryText,
          step,
        })
      )
    );

    const totalBitmapBytes = sourceResults.reduce((acc, r) => acc + r.bitmapBytes, 0);
    const totalCandidates = sourceResults.reduce((acc, r) => acc + r.items.length, 0);
    const memoryGuard = evaluateMemoryCeiling({
      bitmapBytes: totalBitmapBytes,
      candidateCount: totalCandidates,
      simulatedWorkingSetMb: parsed.simulatedWorkingSetMb,
    });

    this.recordTransition({
      transitions,
      progressFrames,
      id: queryId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: "FUSING",
      detail: `Fusing ${totalCandidates} candidates via RRF (k=${parsed.rrfK})`,
      payload: {
        totalCandidates,
        spilledToDisk: memoryGuard.spilledToDisk,
        spillPartitionCount: memoryGuard.spillPartitionCount,
      },
    });

    const fusedItems = buildFusedDocuments(sourceResults, plan, parsed.rrfK);
    const page = slicePageWithCursor({
      fusedItems,
      offset: initialOffset,
      limit: parsed.limit,
      queryChecksum,
    });

    const fallbackReasons = sourceResults
      .filter((r) => r.degradedFallback && r.fallbackReason)
      .map((r) => r.fallbackReason ?? "SES2_FALLBACK");
    const degradedFallback = sourceResults.some((r) => r.degradedFallback);
    const finalStatus: F06StateStatus = degradedFallback ? "DEGRADED_FALLBACK" : "COMPLETED";

    const finalRecord = this.recordTransition({
      transitions,
      progressFrames,
      id: queryId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: finalStatus,
      detail: degradedFallback
        ? "Completed with SES-2 deterministic local fallback"
        : "Completed federated RRF ranking and pagination",
      payload: {
        totalMatched: fusedItems.length,
        returnedCount: page.items.length,
        spilledToDisk: memoryGuard.spilledToDisk,
        degradedFallback,
      },
    });

    const cloudEvent = F06CloudEventSchema.parse({
      specversion: "1.0",
      id: `evt_f06_${sha256Hex(`${queryId}:${finalRecord.audit_checksum}`).slice(0, 16)}`,
      type: F06_CLOUDEVENT_TYPE,
      source: F06_CLOUDEVENT_SOURCE,
      subject: `tenant/${params.tenantId}/poll/${parsed.pollId}`,
      time: new Date(this.nowMs()).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F06_FEATURE_ID,
        contractVersion: F06_CONTRACT_VERSION,
        tenantId: params.tenantId,
        queryId,
        pollId: parsed.pollId,
        totalMatched: fusedItems.length,
        returnedCount: page.items.length,
        spilledToDisk: memoryGuard.spilledToDisk,
        degradedFallback,
        auditChecksum: finalRecord.audit_checksum,
        correlationId: params.correlationId,
      },
    });

    const result: FederatedPollQueryResult = {
      featureId: F06_FEATURE_ID,
      contractVersion: F06_CONTRACT_VERSION,
      entityName: F06_ENTITY_NAME,
      queryId,
      tenantId: params.tenantId,
      pollId: parsed.pollId,
      status: finalStatus,
      idempotentReplay: false,
      degradedFallback,
      fallbackReasons,
      plan,
      memoryGuard,
      items: page.items,
      pagination: {
        totalMatched: fusedItems.length,
        offset: initialOffset,
        limit: parsed.limit,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      },
      auditChecksum: finalRecord.audit_checksum,
      stateTransitions: transitions,
      cloudEvent,
      progressFrames,
      latencyMs: Math.max(0, this.nowMs() - startMs),
    };

    this.querySnapshots.set(queryId, {
      queryId,
      tenantId: params.tenantId,
      pollId: parsed.pollId,
      queryChecksum,
      fusedItems,
    });
    this.stateHistory.set(queryId, transitions);
    this.idempotencyLedger.set(ledgerKey, { requestDigest, result });

    return result;
  }

  private validateRequest(rawPayload: unknown): AmpPollQueryRequest {
    const parsed = AmpPollQueryRequestSchema.safeParse(rawPayload);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
      throw new SchemaValidationError(issues);
    }
    return parsed.data;
  }

  private recordTransition(params: {
    readonly transitions: F06StateRecord[];
    readonly progressFrames: ProgressFrame[];
    readonly id: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F06StateStatus;
    readonly detail: string;
    readonly payload: Readonly<Record<string, unknown>>;
  }): F06StateRecord {
    const now = this.nowMs();
    const payloadJson = canonicalJsonStringify(params.payload);
    const auditChecksum = computeAuditChecksum({
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: payloadJson,
    });

    const record = F06StateRecordSchema.parse({
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: payloadJson,
      audit_checksum: auditChecksum,
      created_at_ms: params.transitions.length > 0 ? params.transitions[0].created_at_ms : now,
      updated_at_ms: now,
    });

    this.verifyStateRecordChecksum(record);
    params.transitions.push(record);
    params.progressFrames.push({
      stage: params.status,
      timestampMs: now,
      detail: params.detail,
    });
    return record;
  }
}
