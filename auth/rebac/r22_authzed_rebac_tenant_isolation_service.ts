import { z } from "zod";
import {
  AuthzedRebacTenantIsolationAdapter,
  type TransactionalOutboxEntry,
} from "./r22_authzed_rebac_tenant_isolation_adapter";
import {
  type F09CloudEvent,
  F09CloudEventSchema,
  type F09IncidentStatus,
  type F09StateRecord,
  F09_CLOUDEVENT_SOURCE,
  F09_CLOUDEVENT_TYPE,
  F09_CONTRACT_VERSION,
  F09_ENTITY_NAME,
  F09_FEATURE_ID,
  type RebacCheckDecision,
  RebacCheckDecisionSchema,
  type RebacTenantIsolationRequest,
  RebacTenantIsolationRequestSchema,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  sha256Hex,
} from "./r22_authzed_rebac_tenant_isolation_schema";

export class IdempotencyConflictError extends Error {
  public readonly code = "IDEMPOTENCY_KEY_CONFLICT" as const;

  constructor(idempotencyKey: string) {
    super(`Idempotency-Key '${idempotencyKey}' was already used with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export class AuditChecksumTamperError extends Error {
  public readonly code = "AUDIT_CHECKSUM_MISMATCH" as const;

  constructor(recordId: string) {
    super(`Audit checksum verification failed for state record '${recordId}'`);
    this.name = "AuditChecksumTamperError";
  }
}

export interface F09StateStoreLike {
  getByTenantAndIdempotencyKey(tenantId: string, idempotencyKey: string): F09StateRecord | undefined;
  upsert(record: F09StateRecord): void;
  listByTenant(tenantId: string): readonly F09StateRecord[];
}

export class InMemoryF09StateStore implements F09StateStoreLike {
  private readonly records = new Map<string, F09StateRecord>();

  public getByTenantAndIdempotencyKey(tenantId: string, idempotencyKey: string): F09StateRecord | undefined {
    return this.records.get(`${tenantId}::${idempotencyKey}`);
  }

  public upsert(record: F09StateRecord): void {
    this.records.set(`${record.tenant_id}::${record.idempotency_key}`, record);
  }

  public listByTenant(tenantId: string): readonly F09StateRecord[] {
    const out: F09StateRecord[] = [];
    for (const record of this.records.values()) {
      if (record.tenant_id === tenantId) {
        out.push(record);
      }
    }
    return out;
  }
}

export interface RebacTenantIsolationResult {
  readonly featureId: typeof F09_FEATURE_ID;
  readonly contractVersion: typeof F09_CONTRACT_VERSION;
  readonly entityName: typeof F09_ENTITY_NAME;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly replayed: boolean;
  readonly degradedFallback: boolean;
  readonly stateRecord: F09StateRecord;
  readonly cloudEvent: F09CloudEvent;
  readonly decisions: readonly RebacCheckDecision[];
  readonly metrics: {
    readonly checkCount: number;
    readonly allowedCount: number;
    readonly deniedCount: number;
    readonly degradedFallbackCount: number;
    readonly outboxReplayedCount: number;
    readonly observedAvailability: number;
    readonly totalDurationMs: number;
  };
}

const StoredF09EnvelopeSchema = z.object({
  requestHash: z.string().min(64),
  result: z.object({
    featureId: z.literal(F09_FEATURE_ID),
    contractVersion: z.literal(F09_CONTRACT_VERSION),
    entityName: z.literal(F09_ENTITY_NAME),
    tenantId: z.string().min(1),
    idempotencyKey: z.string().min(1),
    correlationId: z.string().min(1),
    degradedFallback: z.boolean(),
    cloudEvent: F09CloudEventSchema,
    decisions: z.array(RebacCheckDecisionSchema),
    metrics: z.object({
      checkCount: z.number().int().nonnegative(),
      allowedCount: z.number().int().nonnegative(),
      deniedCount: z.number().int().nonnegative(),
      degradedFallbackCount: z.number().int().nonnegative(),
      outboxReplayedCount: z.number().int().nonnegative(),
      observedAvailability: z.number().min(0).max(1),
      totalDurationMs: z.number().nonnegative(),
    }),
  }),
});

type StoredF09Envelope = z.infer<typeof StoredF09EnvelopeSchema>;

export interface F09ProgressEvent {
  readonly index: number;
  readonly total: number;
  readonly decision: RebacCheckDecision;
}

export interface AuthzedRebacTenantIsolationServiceConfig {
  readonly adapter?: AuthzedRebacTenantIsolationAdapter;
  readonly stateStore?: F09StateStoreLike;
  readonly now?: () => number;
}

export function verifyF09StateRecordChecksum(record: F09StateRecord): boolean {
  const expected = computeAuditChecksum({
    id: record.id,
    tenant_id: record.tenant_id,
    idempotency_key: record.idempotency_key,
    status: record.status,
    payload_json: record.payload_json,
  });
  return expected === record.audit_checksum;
}

function buildStateRecord(params: {
  readonly id: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: F09IncidentStatus;
  readonly payloadJson: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}): F09StateRecord {
  const auditChecksum = computeAuditChecksum({
    id: params.id,
    tenant_id: params.tenantId,
    idempotency_key: params.idempotencyKey,
    status: params.status,
    payload_json: params.payloadJson,
  });
  return {
    id: params.id,
    tenant_id: params.tenantId,
    idempotency_key: params.idempotencyKey,
    status: params.status,
    payload_json: params.payloadJson,
    audit_checksum: auditChecksum,
    created_at_ms: params.createdAtMs,
    updated_at_ms: params.updatedAtMs,
  };
}

function parseStoredEnvelope(payloadJson: string): StoredF09Envelope | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    const validated = StoredF09EnvelopeSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

function deriveFinalStatus(degradedFallback: boolean, outboxReplayedCount: number): F09IncidentStatus {
  if (degradedFallback) {
    return "DEGRADED_FALLBACK";
  }
  if (outboxReplayedCount > 0) {
    return "OUTBOX_REPLAYED";
  }
  return "COMPLETED";
}

export class AuthzedRebacTenantIsolationService {
  private readonly adapter: AuthzedRebacTenantIsolationAdapter;
  private readonly stateStore: F09StateStoreLike;
  private readonly now: () => number;

  constructor(config: AuthzedRebacTenantIsolationServiceConfig = {}) {
    this.adapter = config.adapter ?? new AuthzedRebacTenantIsolationAdapter();
    this.stateStore = config.stateStore ?? new InMemoryF09StateStore();
    this.now = config.now ?? (() => Date.now());
  }

  public getOpenShardCircuitCount(): number {
    return this.adapter.countOpenShardCircuits();
  }

  public getObservedAvailability(): number {
    return this.adapter.getObservedAvailability();
  }

  public getOutboxForTenant(tenantId: string): readonly TransactionalOutboxEntry[] {
    return this.adapter.getOutboxForTenant(tenantId);
  }

  public listTenantStateRecords(tenantId: string): readonly F09StateRecord[] {
    const records = this.stateStore.listByTenant(tenantId);
    for (const record of records) {
      if (!verifyF09StateRecordChecksum(record)) {
        throw new AuditChecksumTamperError(record.id);
      }
    }
    return records;
  }

  public async evaluateTenantRebacBatch(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
    readonly onProgress?: (event: F09ProgressEvent) => void;
  }): Promise<RebacTenantIsolationResult> {
    const startedAt = this.now();
    const request: RebacTenantIsolationRequest = RebacTenantIsolationRequestSchema.parse(params.rawPayload);

    assertValidOpenMlsContext(request.openMls);

    const requestHash = sha256Hex(canonicalJsonStringify(request));
    const existing = this.stateStore.getByTenantAndIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return this.replayExistingRecord(existing, requestHash, params.idempotencyKey, params.onProgress);
    }

    this.adapter.consumeAdaptiveRateLimit(params.tenantId, request.checks.length);

    const recordId = `f09_${sha256Hex(`${params.tenantId}:${params.idempotencyKey}:${startedAt}`).slice(0, 20)}`;
    this.stateStore.upsert(
      buildStateRecord({
        id: recordId,
        tenantId: params.tenantId,
        idempotencyKey: params.idempotencyKey,
        status: "EVALUATED",
        payloadJson: canonicalJsonStringify({ requestHash, phase: "EVALUATED" }),
        createdAtMs: startedAt,
        updatedAtMs: this.now(),
      })
    );

    const decisions: RebacCheckDecision[] = [];
    let allowedCount = 0;
    let deniedCount = 0;
    let degradedFallbackCount = 0;

    for (let i = 0; i < request.checks.length; i += 1) {
      const decision = await this.adapter.evaluateRebacCheck({
        tenantId: params.tenantId,
        check: request.checks[i],
        correlationId: params.correlationId,
      });
      decisions.push(decision);
      if (decision.allowed) {
        allowedCount += 1;
      } else {
        deniedCount += 1;
      }
      if (decision.degraded) {
        degradedFallbackCount += 1;
      }
      params.onProgress?.({ index: i, total: request.checks.length, decision });
    }

    const outboxReplayedCount = request.replayOutboxAfterCheck
      ? await this.adapter.replayPendingOutbox(params.tenantId)
      : 0;

    const finishedAt = this.now();
    const degradedFallback = degradedFallbackCount > 0;
    const finalStatus = deriveFinalStatus(degradedFallback, outboxReplayedCount);

    const cloudEvent: F09CloudEvent = {
      specversion: "1.0",
      id: `ce_${sha256Hex(`${recordId}:${finishedAt}`).slice(0, 24)}`,
      type: F09_CLOUDEVENT_TYPE,
      source: F09_CLOUDEVENT_SOURCE,
      subject: `${params.tenantId}/${request.policyVersion}`,
      time: new Date(finishedAt).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F09_FEATURE_ID,
        contractVersion: F09_CONTRACT_VERSION,
        tenantId: params.tenantId,
        policyVersion: request.policyVersion,
        checkCount: request.checks.length,
        allowedCount,
        deniedCount,
        degradedFallbackCount,
        outboxReplayedCount,
        degradedFallback,
        correlationId: params.correlationId,
      },
    };

    const resultCore: Omit<RebacTenantIsolationResult, "replayed" | "stateRecord"> = {
      featureId: F09_FEATURE_ID,
      contractVersion: F09_CONTRACT_VERSION,
      entityName: F09_ENTITY_NAME,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      degradedFallback,
      cloudEvent,
      decisions,
      metrics: {
        checkCount: request.checks.length,
        allowedCount,
        deniedCount,
        degradedFallbackCount,
        outboxReplayedCount,
        observedAvailability: this.adapter.getObservedAvailability(),
        totalDurationMs: Math.max(0, finishedAt - startedAt),
      },
    };

    const finalRecord = buildStateRecord({
      id: recordId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: finalStatus,
      payloadJson: canonicalJsonStringify({ requestHash, result: resultCore }),
      createdAtMs: startedAt,
      updatedAtMs: finishedAt,
    });
    this.stateStore.upsert(finalRecord);

    return {
      ...resultCore,
      replayed: false,
      stateRecord: finalRecord,
    };
  }

  private replayExistingRecord(
    existing: F09StateRecord,
    requestHash: string,
    idempotencyKey: string,
    onProgress?: (event: F09ProgressEvent) => void
  ): RebacTenantIsolationResult {
    if (!verifyF09StateRecordChecksum(existing)) {
      throw new AuditChecksumTamperError(existing.id);
    }
    const envelope = parseStoredEnvelope(existing.payload_json);
    if (!envelope || envelope.requestHash !== requestHash) {
      throw new IdempotencyConflictError(idempotencyKey);
    }
    const decisions = envelope.result.decisions;
    for (let i = 0; i < decisions.length; i += 1) {
      onProgress?.({ index: i, total: decisions.length, decision: decisions[i] });
    }
    return {
      ...envelope.result,
      replayed: true,
      stateRecord: existing,
    };
  }
}
