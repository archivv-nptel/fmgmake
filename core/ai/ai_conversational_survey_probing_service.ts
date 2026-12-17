import { z } from "zod";
import {
  type AdapterProbeResult,
  AiConversationalProbingAdapter,
  type PoolCircuitState,
} from "./ai_conversational_survey_probing_adapter";
import {
  type CompactedSnapshot,
  CompactedSnapshotSchema,
  type F03CloudEvent,
  F03CloudEventSchema,
  type F03StateRecord,
  F03StateRecordSchema,
  type F03StateStatus,
  F03_CLOUDEVENT_SOURCE,
  F03_CLOUDEVENT_TYPE,
  F03_CONTRACT_VERSION,
  F03_ENTITY_NAME,
  F03_FEATURE_ID,
  type GeneratedProbe,
  GeneratedProbeSchema,
  type ProbingDeltaOperation,
  type ProbingSyncRequest,
  ProbingSyncRequestSchema,
  type VectorClock,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  compareDeltaPrecedence,
  computeAuditChecksum,
  encodeWsBinaryFrame,
  mergeVectorClocks,
  nextLamportClock,
  sha256Hex,
} from "./ai_conversational_survey_probing_schema";

export class SchemaValidationError extends Error {
  public readonly code = "F03_SCHEMA_VALIDATION_ERROR" as const;
  public readonly issues: readonly { readonly path: string; readonly message: string }[];

  constructor(issues: readonly { readonly path: string; readonly message: string }[]) {
    super(`Schema validation failed (${issues.length} issue(s))`);
    this.name = "SchemaValidationError";
    this.issues = issues;
  }
}

export class TenantIsolationError extends Error {
  public readonly code = "F03_TENANT_ISOLATION_VIOLATION" as const;

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export class IdempotencyConflictError extends Error {
  public readonly code = "F03_IDEMPOTENCY_CONFLICT" as const;

  constructor(idempotencyKey: string) {
    super(`Idempotency-Key "${idempotencyKey}" was already used with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export class ChecksumMismatchError extends Error {
  public readonly code = "F03_AUDIT_CHECKSUM_MISMATCH" as const;

  constructor(recordId: string) {
    super(`Audit checksum verification failed for state record ${recordId}`);
    this.name = "ChecksumMismatchError";
  }
}

export class SessionNotFoundError extends Error {
  public readonly code = "F03_SESSION_NOT_FOUND" as const;

  constructor(sessionId: string) {
    super(`Probing session "${sessionId}" not found for tenant`);
    this.name = "SessionNotFoundError";
  }
}

export interface F03StateStore {
  getByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<F03StateRecord | null>;
  upsert(record: F03StateRecord): Promise<void>;
}

export class InMemoryF03StateStore implements F03StateStore {
  private readonly records = new Map<string, F03StateRecord>();

  public async getByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<F03StateRecord | null> {
    const rec = this.records.get(`${tenantId}::${idempotencyKey}`);
    return rec ? { ...rec } : null;
  }

  public async upsert(record: F03StateRecord): Promise<void> {
    this.records.set(`${record.tenant_id}::${record.idempotency_key}`, { ...record });
  }

  // Test helper to simulate storage tampering
  public tamperChecksum(tenantId: string, idempotencyKey: string, badChecksum: string): void {
    const key = `${tenantId}::${idempotencyKey}`;
    const existing = this.records.get(key);
    if (existing) {
      this.records.set(key, { ...existing, audit_checksum: badChecksum });
    }
  }
}

const StoredExecutionPayloadSchema = z.object({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  sessionId: z.string().min(1),
  surveyId: z.string().min(1),
  appliedDeltas: z.number().int().nonnegative(),
  ignoredStaleDeltas: z.number().int().nonnegative(),
  snapshot: CompactedSnapshotSchema,
  probes: z.array(GeneratedProbeSchema),
  cloudEvent: F03CloudEventSchema,
  degradedFallback: z.boolean(),
  fallbackReason: z.string().optional(),
  wsBinaryFrameBase64: z.string().min(1),
});

type StoredExecutionPayload = z.infer<typeof StoredExecutionPayloadSchema>;

export interface ProbingProgressFrame {
  readonly stage: "RECONCILING" | "DELTA_APPLIED" | "SNAPSHOT_COMPACTED" | "PROBE_GENERATED" | "COMPLETED";
  readonly sequence: number;
  readonly sessionId: string;
  readonly lamportClock: number;
  readonly snapshotChecksum?: string;
  readonly probeCount?: number;
  readonly degradedFallback?: boolean;
  readonly timestampIso: string;
}

export interface ProbingSyncResult {
  readonly featureId: typeof F03_FEATURE_ID;
  readonly contractVersion: typeof F03_CONTRACT_VERSION;
  readonly entityName: typeof F03_ENTITY_NAME;
  readonly stateRecordId: string;
  readonly status: F03StateStatus;
  readonly auditChecksum: string;
  readonly idempotentReplay: boolean;
  readonly tenantId: string;
  readonly sessionId: string;
  readonly surveyId: string;
  readonly appliedDeltas: number;
  readonly ignoredStaleDeltas: number;
  readonly snapshot: CompactedSnapshot;
  readonly probes: readonly GeneratedProbe[];
  readonly cloudEvent: F03CloudEvent;
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
  readonly propagationLatencyMs: number;
  readonly wsBinaryFrameBase64: string;
  readonly progressFrames: readonly ProbingProgressFrame[];
}

export interface ReconnectCatchUpResult {
  readonly featureId: typeof F03_FEATURE_ID;
  readonly contractVersion: typeof F03_CONTRACT_VERSION;
  readonly tenantId: string;
  readonly sessionId: string;
  readonly surveyId: string;
  readonly sinceLamportClock: number;
  readonly currentLamportClock: number;
  readonly vectorClock: VectorClock;
  readonly fullSnapshotRequired: boolean;
  readonly missingDeltas: readonly ProbingDeltaOperation[];
  readonly snapshot: CompactedSnapshot;
  readonly wsBinaryFrameBase64: string;
  readonly catchUpLatencyMs: number;
}

interface InternalFieldState {
  value: string | number | boolean | null;
  deleted: boolean;
  lamportClock: number;
  nodeId: string;
  opId: string;
}

interface InternalSessionState {
  readonly tenantId: string;
  readonly sessionId: string;
  surveyId: string;
  lamportClock: number;
  vectorClock: VectorClock;
  compactionWatermark: number;
  appliedOpCount: number;
  readonly seenOpIds: Set<string>;
  readonly fields: Map<string, InternalFieldState>;
  readonly deltaLog: ProbingDeltaOperation[];
}

const MAX_DELTA_LOG_BEFORE_COMPACTION = 64;
const RETAINED_RECONNECT_WINDOW = 32;

export class AiConversationalSurveyProbingService {
  private readonly adapter: AiConversationalProbingAdapter;
  private readonly store: F03StateStore;
  private readonly sessions = new Map<string, InternalSessionState>();
  private readonly inFlight = new Map<string, Promise<ProbingSyncResult>>();
  private readonly now: () => number;

  constructor(params?: {
    readonly adapter?: AiConversationalProbingAdapter;
    readonly store?: F03StateStore;
    readonly now?: () => number;
  }) {
    this.adapter = params?.adapter ?? new AiConversationalProbingAdapter();
    this.store = params?.store ?? new InMemoryF03StateStore();
    this.now = params?.now ?? (() => Date.now());
  }

  public getPoolCircuitState(): PoolCircuitState {
    return this.adapter.getCircuitState();
  }

  public async executeProbingSync(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
  }): Promise<ProbingSyncResult> {
    const startedAt = this.now();
    const parsed = ProbingSyncRequestSchema.safeParse(params.rawPayload);
    if (!parsed.success) {
      throw new SchemaValidationError(
        parsed.error.issues.map((issue) => ({
          path: issue.path.join(".") || "root",
          message: issue.message,
        }))
      );
    }

    const request = parsed.data;
    assertValidOpenMlsContext(request.openMls);

    const requestHash = sha256Hex(canonicalJsonStringify(request));
    const flightKey = `${params.tenantId}::${params.idempotencyKey}`;

    const existingRecord = await this.store.getByIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existingRecord) {
      return this.replayStoredRecord(existingRecord, params.tenantId, requestHash, startedAt);
    }

    const pendingFlight = this.inFlight.get(flightKey);
    if (pendingFlight) {
      const result = await pendingFlight;
      const storedAfterFlight = await this.store.getByIdempotencyKey(params.tenantId, params.idempotencyKey);
      if (storedAfterFlight) {
        return this.replayStoredRecord(storedAfterFlight, params.tenantId, requestHash, startedAt);
      }
      return { ...result, idempotentReplay: true };
    }

    const workPromise = this.runFreshExecution(
      params.tenantId,
      params.idempotencyKey,
      params.correlationId,
      request,
      requestHash,
      startedAt
    );

    const trackedPromise = workPromise.finally(() => {
      this.inFlight.delete(flightKey);
    });
    // Prevent unhandled rejection if caller catches after coalescing
    trackedPromise.catch(() => undefined);
    this.inFlight.set(flightKey, trackedPromise);

    return trackedPromise;
  }

  public getReconnectCatchUp(params: {
    readonly tenantId: string;
    readonly sessionId: string;
    readonly sinceLamportClock?: number;
  }): ReconnectCatchUpResult {
    const startedAt = this.now();
    const sessionKey = `${params.tenantId}::${params.sessionId}`;
    const session = this.sessions.get(sessionKey);
    if (!session) {
      throw new SessionNotFoundError(params.sessionId);
    }
    if (session.tenantId !== params.tenantId) {
      throw new TenantIsolationError("Cross-tenant session catch-up denied");
    }

    const sinceClock = params.sinceLamportClock ?? 0;
    const snapshot = this.buildCompactedSnapshot(session);
    const fullSnapshotRequired = sinceClock === 0 || sinceClock < session.compactionWatermark;
    const missingDeltas = fullSnapshotRequired
      ? []
      : session.deltaLog
          .filter((delta) => delta.lamportClock > sinceClock)
          .toSorted((a, b) => compareDeltaPrecedence(a, b));

    const payloadBytes = new TextEncoder().encode(
      canonicalJsonStringify({
        fullSnapshotRequired,
        snapshot,
        missingDeltas,
      })
    );
    const wsFrame = encodeWsBinaryFrame({
      frameType: fullSnapshotRequired ? "SNAPSHOT" : "CATCHUP_ACK",
      sequence: session.appliedOpCount,
      lamportClock: session.lamportClock,
      payload: payloadBytes,
    });

    return {
      featureId: F03_FEATURE_ID,
      contractVersion: F03_CONTRACT_VERSION,
      tenantId: params.tenantId,
      sessionId: session.sessionId,
      surveyId: session.surveyId,
      sinceLamportClock: sinceClock,
      currentLamportClock: session.lamportClock,
      vectorClock: { ...session.vectorClock },
      fullSnapshotRequired,
      missingDeltas,
      snapshot,
      wsBinaryFrameBase64: Buffer.from(wsFrame).toString("base64"),
      catchUpLatencyMs: Math.max(0, this.now() - startedAt),
    };
  }

  private async runFreshExecution(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    request: ProbingSyncRequest,
    requestHash: string,
    startedAt: number
  ): Promise<ProbingSyncResult> {
    const rebac = await this.adapter.verifyTenantRebac({
      tenantId,
      sessionId: request.sessionId,
      action: "probing:write",
    });
    if (!rebac.allowed) {
      throw new TenantIsolationError(`OWN-19 ReBAC denied probing:write for tenant ${tenantId}`);
    }

    const recordId = `f03_${sha256Hex(`${tenantId}:${idempotencyKey}`).slice(0, 20)}`;
    const progressFrames: ProbingProgressFrame[] = [];
    let seq = 1;

    await this.persistStateTransition({
      id: recordId,
      tenantId,
      idempotencyKey,
      status: "RECONCILING",
      payloadJson: canonicalJsonStringify({
        requestHash,
        sessionId: request.sessionId,
        surveyId: request.surveyId,
      }),
      createdAtMs: startedAt,
    });

    progressFrames.push({
      stage: "RECONCILING",
      sequence: seq++,
      sessionId: request.sessionId,
      lamportClock: 0,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const session = this.getOrCreateSession(tenantId, request.sessionId, request.surveyId);
    const { appliedDeltas, ignoredStaleDeltas } = this.reconcileDeltas(session, request.deltas);

    progressFrames.push({
      stage: "DELTA_APPLIED",
      sequence: seq++,
      sessionId: request.sessionId,
      lamportClock: session.lamportClock,
      timestampIso: new Date(this.now()).toISOString(),
    });

    this.compactSessionLogIfNeeded(session);
    const snapshot = this.buildCompactedSnapshot(session);

    progressFrames.push({
      stage: "SNAPSHOT_COMPACTED",
      sequence: seq++,
      sessionId: request.sessionId,
      lamportClock: snapshot.lamportClock,
      snapshotChecksum: snapshot.snapshotChecksum,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const probeResult: AdapterProbeResult = await this.adapter.generateProbesWithFallback({
      tenantId,
      sessionId: request.sessionId,
      surveyId: request.surveyId,
      respondentPrompt: request.respondentPrompt,
      locale: request.locale,
      maxProbes: request.maxProbes,
      snapshot,
      correlationId,
    });

    progressFrames.push({
      stage: "PROBE_GENERATED",
      sequence: seq++,
      sessionId: request.sessionId,
      lamportClock: snapshot.lamportClock,
      snapshotChecksum: snapshot.snapshotChecksum,
      probeCount: probeResult.probes.length,
      degradedFallback: probeResult.degradedFallback,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const cloudEvent: F03CloudEvent = {
      specversion: "1.0",
      id: `evt_f03_${sha256Hex(`${recordId}:${snapshot.snapshotChecksum}`).slice(0, 20)}`,
      type: F03_CLOUDEVENT_TYPE,
      source: F03_CLOUDEVENT_SOURCE,
      subject: `${tenantId}/${request.sessionId}`,
      time: new Date(this.now()).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F03_FEATURE_ID,
        contractVersion: F03_CONTRACT_VERSION,
        tenantId,
        sessionId: request.sessionId,
        surveyId: request.surveyId,
        lamportClock: snapshot.lamportClock,
        snapshotChecksum: snapshot.snapshotChecksum,
        probeCount: probeResult.probes.length,
        degradedFallback: probeResult.degradedFallback,
        correlationId,
      },
    };

    const wsPayload = new TextEncoder().encode(
      canonicalJsonStringify({
        snapshot,
        probes: probeResult.probes,
        cloudEventId: cloudEvent.id,
      })
    );
    const wsBinaryFrame = encodeWsBinaryFrame({
      frameType: "SNAPSHOT",
      sequence: session.appliedOpCount,
      lamportClock: snapshot.lamportClock,
      payload: wsPayload,
    });
    const wsBinaryFrameBase64 = Buffer.from(wsBinaryFrame).toString("base64");

    const finalStatus: F03StateStatus = probeResult.degradedFallback ? "DEGRADED_FALLBACK" : "COMPLETED";
    const storedPayload: StoredExecutionPayload = {
      requestHash,
      sessionId: request.sessionId,
      surveyId: request.surveyId,
      appliedDeltas,
      ignoredStaleDeltas,
      snapshot,
      probes: [...probeResult.probes],
      cloudEvent,
      degradedFallback: probeResult.degradedFallback,
      fallbackReason: probeResult.fallbackReason,
      wsBinaryFrameBase64,
    };

    const finalRecord = await this.persistStateTransition({
      id: recordId,
      tenantId,
      idempotencyKey,
      status: finalStatus,
      payloadJson: canonicalJsonStringify(storedPayload),
      createdAtMs: startedAt,
    });

    progressFrames.push({
      stage: "COMPLETED",
      sequence: seq,
      sessionId: request.sessionId,
      lamportClock: snapshot.lamportClock,
      snapshotChecksum: snapshot.snapshotChecksum,
      probeCount: probeResult.probes.length,
      degradedFallback: probeResult.degradedFallback,
      timestampIso: new Date(this.now()).toISOString(),
    });

    return {
      featureId: F03_FEATURE_ID,
      contractVersion: F03_CONTRACT_VERSION,
      entityName: F03_ENTITY_NAME,
      stateRecordId: finalRecord.id,
      status: finalRecord.status,
      auditChecksum: finalRecord.audit_checksum,
      idempotentReplay: false,
      tenantId,
      sessionId: request.sessionId,
      surveyId: request.surveyId,
      appliedDeltas,
      ignoredStaleDeltas,
      snapshot,
      probes: probeResult.probes,
      cloudEvent,
      degradedFallback: probeResult.degradedFallback,
      fallbackReason: probeResult.fallbackReason,
      propagationLatencyMs: Math.max(0, this.now() - startedAt),
      wsBinaryFrameBase64,
      progressFrames,
    };
  }

  private replayStoredRecord(
    record: F03StateRecord,
    tenantId: string,
    requestHash: string,
    startedAt: number
  ): ProbingSyncResult {
    const validatedRecord = F03StateRecordSchema.parse(record);
    if (validatedRecord.tenant_id !== tenantId) {
      throw new TenantIsolationError("Stored state record belongs to a different tenant");
    }

    const expectedChecksum = computeAuditChecksum({
      id: validatedRecord.id,
      tenant_id: validatedRecord.tenant_id,
      idempotency_key: validatedRecord.idempotency_key,
      status: validatedRecord.status,
      payload_json: validatedRecord.payload_json,
    });
    if (expectedChecksum !== validatedRecord.audit_checksum) {
      throw new ChecksumMismatchError(validatedRecord.id);
    }

    const rawDecoded: unknown = JSON.parse(validatedRecord.payload_json);
    const parsedPayload = StoredExecutionPayloadSchema.safeParse(rawDecoded);
    if (!parsedPayload.success) {
      throw new ChecksumMismatchError(validatedRecord.id);
    }
    const stored = parsedPayload.data;

    if (stored.requestHash !== requestHash) {
      throw new IdempotencyConflictError(validatedRecord.idempotency_key);
    }

    return {
      featureId: F03_FEATURE_ID,
      contractVersion: F03_CONTRACT_VERSION,
      entityName: F03_ENTITY_NAME,
      stateRecordId: validatedRecord.id,
      status: validatedRecord.status,
      auditChecksum: validatedRecord.audit_checksum,
      idempotentReplay: true,
      tenantId: validatedRecord.tenant_id,
      sessionId: stored.sessionId,
      surveyId: stored.surveyId,
      appliedDeltas: stored.appliedDeltas,
      ignoredStaleDeltas: stored.ignoredStaleDeltas,
      snapshot: stored.snapshot,
      probes: stored.probes,
      cloudEvent: stored.cloudEvent,
      degradedFallback: stored.degradedFallback,
      fallbackReason: stored.fallbackReason,
      propagationLatencyMs: Math.max(0, this.now() - startedAt),
      wsBinaryFrameBase64: stored.wsBinaryFrameBase64,
      progressFrames: [
        {
          stage: "COMPLETED",
          sequence: 1,
          sessionId: stored.sessionId,
          lamportClock: stored.snapshot.lamportClock,
          snapshotChecksum: stored.snapshot.snapshotChecksum,
          probeCount: stored.probes.length,
          degradedFallback: stored.degradedFallback,
          timestampIso: new Date(this.now()).toISOString(),
        },
      ],
    };
  }

  private getOrCreateSession(tenantId: string, sessionId: string, surveyId: string): InternalSessionState {
    const key = `${tenantId}::${sessionId}`;
    const existing = this.sessions.get(key);
    if (existing) {
      existing.surveyId = surveyId;
      return existing;
    }
    const created: InternalSessionState = {
      tenantId,
      sessionId,
      surveyId,
      lamportClock: 0,
      vectorClock: {},
      compactionWatermark: 0,
      appliedOpCount: 0,
      seenOpIds: new Set<string>(),
      fields: new Map<string, InternalFieldState>(),
      deltaLog: [],
    };
    this.sessions.set(key, created);
    return created;
  }

  private reconcileDeltas(
    session: InternalSessionState,
    deltas: readonly ProbingDeltaOperation[]
  ): { readonly appliedDeltas: number; readonly ignoredStaleDeltas: number } {
    // Sort deterministically so batch order never affects convergence
    const ordered = [...deltas].toSorted((a, b) => compareDeltaPrecedence(a, b));
    let appliedDeltas = 0;
    let ignoredStaleDeltas = 0;

    for (const delta of ordered) {
      if (session.seenOpIds.has(delta.opId)) {
        ignoredStaleDeltas += 1;
        continue;
      }

      session.seenOpIds.add(delta.opId);
      session.lamportClock = nextLamportClock(session.lamportClock, delta.lamportClock);
      session.vectorClock = mergeVectorClocks(session.vectorClock, delta.vectorClock);
      session.vectorClock[delta.nodeId] = Math.max(
        session.vectorClock[delta.nodeId] ?? 0,
        delta.lamportClock
      );

      const currentField = session.fields.get(delta.fieldPath);
      if (
        !currentField ||
        compareDeltaPrecedence(
          { lamportClock: delta.lamportClock, nodeId: delta.nodeId, opId: delta.opId },
          currentField
        ) > 0
      ) {
        session.fields.set(delta.fieldPath, {
          value: delta.value,
          deleted: delta.deleted,
          lamportClock: delta.lamportClock,
          nodeId: delta.nodeId,
          opId: delta.opId,
        });
        appliedDeltas += 1;
        session.appliedOpCount += 1;
        session.deltaLog.push(delta);
      } else {
        ignoredStaleDeltas += 1;
      }
    }

    return { appliedDeltas, ignoredStaleDeltas };
  }

  private compactSessionLogIfNeeded(session: InternalSessionState): void {
    if (session.deltaLog.length <= MAX_DELTA_LOG_BEFORE_COMPACTION) {
      return;
    }
    const sortedLog = session.deltaLog.toSorted((a, b) => compareDeltaPrecedence(a, b));
    session.deltaLog.splice(0, session.deltaLog.length, ...sortedLog);
    const dropCount = session.deltaLog.length - RETAINED_RECONNECT_WINDOW;
    const pruned = session.deltaLog.splice(0, dropCount);
    const highestPrunedClock = pruned.reduce((max, item) => Math.max(max, item.lamportClock), 0);
    session.compactionWatermark = Math.max(session.compactionWatermark, highestPrunedClock);
  }

  private buildCompactedSnapshot(session: InternalSessionState): CompactedSnapshot {
    const sortedFields: Record<
      string,
      {
        value: string | number | boolean | null;
        deleted: boolean;
        lamportClock: number;
        nodeId: string;
        opId: string;
      }
    > = {};

    for (const key of [...session.fields.keys()].toSorted()) {
      const entry = session.fields.get(key);
      if (entry) {
        sortedFields[key] = {
          value: entry.value,
          deleted: entry.deleted,
          lamportClock: entry.lamportClock,
          nodeId: entry.nodeId,
          opId: entry.opId,
        };
      }
    }

    const sortedVectorClock: VectorClock = {};
    for (const node of Object.keys(session.vectorClock).toSorted()) {
      sortedVectorClock[node] = session.vectorClock[node];
    }

    // Deterministic content checksum depends only on canonical logical state
    const snapshotChecksum = sha256Hex(
      canonicalJsonStringify({
        tenantId: session.tenantId,
        sessionId: session.sessionId,
        surveyId: session.surveyId,
        vectorClock: sortedVectorClock,
        fields: sortedFields,
      })
    );

    return {
      sessionId: session.sessionId,
      surveyId: session.surveyId,
      tenantId: session.tenantId,
      lamportClock: session.lamportClock,
      vectorClock: sortedVectorClock,
      compactionWatermark: session.compactionWatermark,
      appliedOpCount: session.appliedOpCount,
      fields: sortedFields,
      snapshotChecksum,
    };
  }

  private async persistStateTransition(params: {
    readonly id: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F03StateStatus;
    readonly payloadJson: string;
    readonly createdAtMs: number;
  }): Promise<F03StateRecord> {
    const updatedAtMs = this.now();
    const auditChecksum = computeAuditChecksum({
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: params.payloadJson,
    });
    const record: F03StateRecord = {
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: params.payloadJson,
      audit_checksum: auditChecksum,
      created_at_ms: params.createdAtMs,
      updated_at_ms: updatedAtMs,
    };
    await this.store.upsert(record);
    return record;
  }
}
