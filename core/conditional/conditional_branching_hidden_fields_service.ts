import { z } from "zod";
import {
  ConditionalGovernanceAdapter,
  type GrpcRebacCheckRequest,
  type GrpcRebacCheckResponse,
  type PolicyAttestationResult,
  type PoolCircuitState,
} from "./conditional_branching_hidden_fields_adapter";
import {
  type AuditChainEntry,
  AuditChainEntrySchema,
  type AuditChainVerificationResult,
  type ConditionalEvaluationRequest,
  ConditionalEvaluationRequestSchema,
  type DagEvaluationOutcome,
  DagEvaluationOutcomeSchema,
  type F05CloudEvent,
  F05CloudEventSchema,
  type F05StateRecord,
  F05StateRecordSchema,
  type F05StateStatus,
  F05_CLOUDEVENT_SOURCE,
  F05_CLOUDEVENT_TYPE,
  F05_CONTRACT_VERSION,
  F05_ENTITY_NAME,
  F05_FEATURE_ID,
  F05_GENESIS_AUDIT_HASH,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  createAuditChainEntry,
  evaluateConditionalDag,
  sha256Hex,
  verifyAuditChain,
} from "./conditional_branching_hidden_fields_schema";

export class SchemaValidationError extends Error {
  public readonly code = "F05_SCHEMA_VALIDATION_ERROR" as const;
  public readonly issues: readonly { readonly path: string; readonly message: string }[];

  constructor(issues: readonly { readonly path: string; readonly message: string }[]) {
    super(`Schema validation failed (${issues.length} issue(s))`);
    this.name = "SchemaValidationError";
    this.issues = issues;
  }
}

export class TenantIsolationError extends Error {
  public readonly code = "F05_TENANT_ISOLATION_VIOLATION" as const;

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export class IdempotencyConflictError extends Error {
  public readonly code = "F05_IDEMPOTENCY_CONFLICT" as const;

  constructor(idempotencyKey: string) {
    super(`Idempotency-Key "${idempotencyKey}" was already used with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export class ChecksumMismatchError extends Error {
  public readonly code = "F05_AUDIT_CHECKSUM_MISMATCH" as const;

  constructor(recordId: string) {
    super(`Audit checksum verification failed for state record ${recordId}`);
    this.name = "ChecksumMismatchError";
  }
}

export class AuditChainTamperError extends Error {
  public readonly code = "F05_AUDIT_CHAIN_TAMPERED" as const;

  constructor(tenantId: string, reason: string) {
    super(`Tamper-evident audit chain verification failed for tenant ${tenantId}: ${reason}`);
    this.name = "AuditChainTamperError";
  }
}

export interface F05StateStore {
  getByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<F05StateRecord | null>;
  upsert(record: F05StateRecord): Promise<void>;
  countByTenant(tenantId: string): Promise<number>;
}

export class InMemoryF05StateStore implements F05StateStore {
  private readonly records = new Map<string, F05StateRecord>();

  public async getByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<F05StateRecord | null> {
    const rec = this.records.get(`${tenantId}::${idempotencyKey}`);
    return rec ? { ...rec } : null;
  }

  public async upsert(record: F05StateRecord): Promise<void> {
    this.records.set(`${record.tenant_id}::${record.idempotency_key}`, { ...record });
  }

  public async countByTenant(tenantId: string): Promise<number> {
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.tenant_id === tenantId) {
        count += 1;
      }
    }
    return count;
  }

  public tamperChecksum(tenantId: string, idempotencyKey: string, badChecksum: string): void {
    const key = `${tenantId}::${idempotencyKey}`;
    const existing = this.records.get(key);
    if (existing) {
      this.records.set(key, { ...existing, audit_checksum: badChecksum });
    }
  }
}

const StoredEvaluationPayloadSchema = z.object({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  ruleSetId: z.string().min(1),
  surveyId: z.string().min(1),
  outcome: DagEvaluationOutcomeSchema,
  attestationDigest: z.string().regex(/^[a-f0-9]{64}$/),
  attestationSource: z.enum(["formbricks_pool", "ses2_deterministic_fallback"]),
  auditChainEntry: AuditChainEntrySchema,
  cloudEvent: F05CloudEventSchema,
  degradedFallback: z.boolean(),
  fallbackReason: z.string().optional(),
});

type StoredEvaluationPayload = z.infer<typeof StoredEvaluationPayloadSchema>;

export interface ConditionalProgressFrame {
  readonly stage:
    | "VALIDATING_DAG"
    | "EVALUATING_RULES"
    | "APPLYING_HIDDEN_FIELDS"
    | "SIGNING_AUDIT_CHAIN"
    | "COMPLETED";
  readonly sequence: number;
  readonly ruleSetId: string;
  readonly evaluationDigest?: string;
  readonly auditEntryHash?: string;
  readonly degradedFallback?: boolean;
  readonly timestampIso: string;
}

export interface ConditionalEvaluationResult {
  readonly featureId: typeof F05_FEATURE_ID;
  readonly contractVersion: typeof F05_CONTRACT_VERSION;
  readonly entityName: typeof F05_ENTITY_NAME;
  readonly stateRecordId: string;
  readonly status: F05StateStatus;
  readonly auditChecksum: string;
  readonly idempotentReplay: boolean;
  readonly tenantId: string;
  readonly ruleSetId: string;
  readonly surveyId: string;
  readonly outcome: DagEvaluationOutcome;
  readonly attestationDigest: string;
  readonly attestationSource: "formbricks_pool" | "ses2_deterministic_fallback";
  readonly auditChainEntry: AuditChainEntry;
  readonly cloudEvent: F05CloudEvent;
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
  readonly verificationLatencyMs: number;
  readonly cacheHit: boolean;
  readonly progressFrames: readonly ConditionalProgressFrame[];
}

export interface AdminAuditReport {
  readonly featureId: typeof F05_FEATURE_ID;
  readonly contractVersion: typeof F05_CONTRACT_VERSION;
  readonly entityName: typeof F05_ENTITY_NAME;
  readonly tenantId: string;
  readonly stateRecordCount: number;
  readonly poolCircuitState: PoolCircuitState;
  readonly auditChain: AuditChainVerificationResult;
  readonly latestEntry: AuditChainEntry | null;
}

const DEFAULT_AUDIT_KEY_ID = "f05_own19_key_v1";
const DEFAULT_AUDIT_SIGNING_SECRET = "f05_meridian_r22_own19_audit_chain_signing_key_v1";

export class ConditionalBranchingHiddenFieldsService {
  private readonly adapter: ConditionalGovernanceAdapter;
  private readonly store: F05StateStore;
  private readonly auditChains = new Map<string, AuditChainEntry[]>();
  private readonly inFlight = new Map<string, Promise<ConditionalEvaluationResult>>();
  private readonly signingKeyId: string;
  private readonly signingSecret: string;
  private readonly now: () => number;

  constructor(params?: {
    readonly adapter?: ConditionalGovernanceAdapter;
    readonly store?: F05StateStore;
    readonly signingKeyId?: string;
    readonly signingSecret?: string;
    readonly now?: () => number;
  }) {
    this.adapter = params?.adapter ?? new ConditionalGovernanceAdapter();
    this.store = params?.store ?? new InMemoryF05StateStore();
    this.signingKeyId = params?.signingKeyId ?? DEFAULT_AUDIT_KEY_ID;
    this.signingSecret = params?.signingSecret ?? DEFAULT_AUDIT_SIGNING_SECRET;
    this.now = params?.now ?? (() => Date.now());
  }

  public getPoolCircuitState(): PoolCircuitState {
    return this.adapter.getCircuitState();
  }

  public async executeGrpcLowLatencyCheck(request: GrpcRebacCheckRequest): Promise<GrpcRebacCheckResponse> {
    return this.adapter.checkRebacGrpc(request);
  }

  public verifyTenantAuditChain(tenantId: string): AuditChainVerificationResult {
    const chain = this.auditChains.get(tenantId) ?? [];
    return verifyAuditChain(chain, this.signingSecret);
  }

  public async getAdminAuditReport(tenantId: string): Promise<AdminAuditReport> {
    const chain = this.auditChains.get(tenantId) ?? [];
    const verification = verifyAuditChain(chain, this.signingSecret);
    const stateRecordCount = await this.store.countByTenant(tenantId);
    const latestEntry = chain.length > 0 ? chain[chain.length - 1] : null;
    return {
      featureId: F05_FEATURE_ID,
      contractVersion: F05_CONTRACT_VERSION,
      entityName: F05_ENTITY_NAME,
      tenantId,
      stateRecordCount,
      poolCircuitState: this.adapter.getCircuitState(),
      auditChain: verification,
      latestEntry,
    };
  }

  public tamperAuditChainForTesting(tenantId: string, index: number, badHash: string): void {
    const chain = this.auditChains.get(tenantId);
    if (chain && index >= 0 && index < chain.length) {
      chain[index] = { ...chain[index], entryHash: badHash };
    }
  }

  public async evaluateBranchingAndHiddenFields(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
  }): Promise<ConditionalEvaluationResult> {
    const startedAt = this.now();
    const parsed = ConditionalEvaluationRequestSchema.safeParse(params.rawPayload);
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

    const workPromise = this.runFreshEvaluation(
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
    trackedPromise.catch(() => undefined);
    this.inFlight.set(flightKey, trackedPromise);

    return trackedPromise;
  }

  private async runFreshEvaluation(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    request: ConditionalEvaluationRequest,
    requestHash: string,
    startedAt: number
  ): Promise<ConditionalEvaluationResult> {
    const rebac = await this.adapter.checkRebacGrpc({
      tenantId,
      ruleSetId: request.ruleSetId,
      action: "conditional:evaluate",
    });
    if (!rebac.allowed) {
      throw new TenantIsolationError(`OWN-19 gRPC ReBAC denied conditional:evaluate for tenant ${tenantId}`);
    }

    const existingVerification = this.verifyTenantAuditChain(tenantId);
    if (!existingVerification.valid) {
      throw new AuditChainTamperError(tenantId, existingVerification.reason ?? "chain_corrupted");
    }

    const recordId = `f05_${sha256Hex(`${tenantId}:${idempotencyKey}`).slice(0, 20)}`;
    const progressFrames: ConditionalProgressFrame[] = [];
    let seq = 1;

    await this.persistStateTransition({
      id: recordId,
      tenantId,
      idempotencyKey,
      status: "EVALUATING",
      payloadJson: canonicalJsonStringify({
        requestHash,
        ruleSetId: request.ruleSetId,
        surveyId: request.surveyId,
      }),
      createdAtMs: startedAt,
    });

    progressFrames.push({
      stage: "VALIDATING_DAG",
      sequence: seq++,
      ruleSetId: request.ruleSetId,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const outcome = evaluateConditionalDag(request);

    progressFrames.push({
      stage: "EVALUATING_RULES",
      sequence: seq++,
      ruleSetId: request.ruleSetId,
      evaluationDigest: outcome.evaluationDigest,
      timestampIso: new Date(this.now()).toISOString(),
    });

    progressFrames.push({
      stage: "APPLYING_HIDDEN_FIELDS",
      sequence: seq++,
      ruleSetId: request.ruleSetId,
      evaluationDigest: outcome.evaluationDigest,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const attestation: PolicyAttestationResult = await this.adapter.attestPolicyWithFallback({
      tenantId,
      ruleSetId: request.ruleSetId,
      surveyId: request.surveyId,
      outcome,
      correlationId,
    });

    if (!attestation.approved) {
      throw new TenantIsolationError(`Policy attestation denied execution for ruleSet ${request.ruleSetId}`);
    }

    const auditChainEntry = this.appendAuditChainEntry({
      tenantId,
      ruleSetId: request.ruleSetId,
      payloadDigest: sha256Hex(`${outcome.evaluationDigest}:${attestation.attestationDigest}`),
    });

    progressFrames.push({
      stage: "SIGNING_AUDIT_CHAIN",
      sequence: seq++,
      ruleSetId: request.ruleSetId,
      evaluationDigest: outcome.evaluationDigest,
      auditEntryHash: auditChainEntry.entryHash,
      degradedFallback: attestation.degradedFallback,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const cloudEvent: F05CloudEvent = {
      specversion: "1.0",
      id: `evt_f05_${sha256Hex(`${recordId}:${auditChainEntry.entryHash}`).slice(0, 20)}`,
      type: F05_CLOUDEVENT_TYPE,
      source: F05_CLOUDEVENT_SOURCE,
      subject: `${tenantId}/${request.ruleSetId}`,
      time: new Date(this.now()).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F05_FEATURE_ID,
        contractVersion: F05_CONTRACT_VERSION,
        tenantId,
        ruleSetId: request.ruleSetId,
        surveyId: request.surveyId,
        nextQuestionId: outcome.nextQuestionId,
        matchedRuleCount: outcome.matchedRuleIds.length,
        evaluationDigest: outcome.evaluationDigest,
        auditEntryHash: auditChainEntry.entryHash,
        degradedFallback: attestation.degradedFallback,
        correlationId,
      },
    };

    const finalStatus: F05StateStatus = attestation.degradedFallback ? "DEGRADED_FALLBACK" : "COMPLETED";
    const storedPayload: StoredEvaluationPayload = {
      requestHash,
      ruleSetId: request.ruleSetId,
      surveyId: request.surveyId,
      outcome,
      attestationDigest: attestation.attestationDigest,
      attestationSource: attestation.source,
      auditChainEntry,
      cloudEvent,
      degradedFallback: attestation.degradedFallback,
      fallbackReason: attestation.fallbackReason,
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
      ruleSetId: request.ruleSetId,
      evaluationDigest: outcome.evaluationDigest,
      auditEntryHash: auditChainEntry.entryHash,
      degradedFallback: attestation.degradedFallback,
      timestampIso: new Date(this.now()).toISOString(),
    });

    return {
      featureId: F05_FEATURE_ID,
      contractVersion: F05_CONTRACT_VERSION,
      entityName: F05_ENTITY_NAME,
      stateRecordId: finalRecord.id,
      status: finalRecord.status,
      auditChecksum: finalRecord.audit_checksum,
      idempotentReplay: false,
      tenantId,
      ruleSetId: request.ruleSetId,
      surveyId: request.surveyId,
      outcome,
      attestationDigest: attestation.attestationDigest,
      attestationSource: attestation.source,
      auditChainEntry,
      cloudEvent,
      degradedFallback: attestation.degradedFallback,
      fallbackReason: attestation.fallbackReason,
      verificationLatencyMs: Math.max(0, this.now() - startedAt),
      cacheHit: attestation.cacheHit,
      progressFrames,
    };
  }

  private replayStoredRecord(
    record: F05StateRecord,
    tenantId: string,
    requestHash: string,
    startedAt: number
  ): ConditionalEvaluationResult {
    const validatedRecord = F05StateRecordSchema.parse(record);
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
    const parsedPayload = StoredEvaluationPayloadSchema.safeParse(rawDecoded);
    if (!parsedPayload.success) {
      throw new ChecksumMismatchError(validatedRecord.id);
    }
    const stored = parsedPayload.data;

    if (stored.requestHash !== requestHash) {
      throw new IdempotencyConflictError(validatedRecord.idempotency_key);
    }

    return {
      featureId: F05_FEATURE_ID,
      contractVersion: F05_CONTRACT_VERSION,
      entityName: F05_ENTITY_NAME,
      stateRecordId: validatedRecord.id,
      status: validatedRecord.status,
      auditChecksum: validatedRecord.audit_checksum,
      idempotentReplay: true,
      tenantId: validatedRecord.tenant_id,
      ruleSetId: stored.ruleSetId,
      surveyId: stored.surveyId,
      outcome: stored.outcome,
      attestationDigest: stored.attestationDigest,
      attestationSource: stored.attestationSource,
      auditChainEntry: stored.auditChainEntry,
      cloudEvent: stored.cloudEvent,
      degradedFallback: stored.degradedFallback,
      fallbackReason: stored.fallbackReason,
      verificationLatencyMs: Math.max(0, this.now() - startedAt),
      cacheHit: true,
      progressFrames: [
        {
          stage: "COMPLETED",
          sequence: 1,
          ruleSetId: stored.ruleSetId,
          evaluationDigest: stored.outcome.evaluationDigest,
          auditEntryHash: stored.auditChainEntry.entryHash,
          degradedFallback: stored.degradedFallback,
          timestampIso: new Date(this.now()).toISOString(),
        },
      ],
    };
  }

  private appendAuditChainEntry(params: {
    readonly tenantId: string;
    readonly ruleSetId: string;
    readonly payloadDigest: string;
  }): AuditChainEntry {
    const chain = this.auditChains.get(params.tenantId) ?? [];
    const previousHash = chain.length > 0 ? chain[chain.length - 1].entryHash : F05_GENESIS_AUDIT_HASH;
    const entry = createAuditChainEntry({
      sequence: chain.length + 1,
      tenantId: params.tenantId,
      ruleSetId: params.ruleSetId,
      previousHash,
      payloadDigest: params.payloadDigest,
      keyId: this.signingKeyId,
      signingSecret: this.signingSecret,
      timestampIso: new Date(this.now()).toISOString(),
    });
    chain.push(entry);
    this.auditChains.set(params.tenantId, chain);
    return entry;
  }

  private async persistStateTransition(params: {
    readonly id: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F05StateStatus;
    readonly payloadJson: string;
    readonly createdAtMs: number;
  }): Promise<F05StateRecord> {
    const updatedAtMs = this.now();
    const auditChecksum = computeAuditChecksum({
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: params.payloadJson,
    });
    const record: F05StateRecord = {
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
