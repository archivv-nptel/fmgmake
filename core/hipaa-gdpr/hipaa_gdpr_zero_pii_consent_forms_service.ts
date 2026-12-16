import { z } from "zod";
import {
  type DurableFallbackQueueItem,
  HipaaGdprConsentDeliveryAdapter,
} from "./hipaa_gdpr_zero_pii_consent_forms_adapter";
import {
  type ConsentFormDispatchRequest,
  ConsentFormDispatchRequestSchema,
  type F07CloudEvent,
  F07CloudEventSchema,
  type F07StateRecord,
  type F07StateStatus,
  F07_CLOUDEVENT_SOURCE,
  F07_CLOUDEVENT_TYPE,
  F07_CONTRACT_VERSION,
  F07_ENTITY_NAME,
  F07_FEATURE_ID,
  type TriggerDeliveryReceipt,
  TriggerDeliveryReceiptSchema,
  assertValidOpenMlsContext,
  assertZeroPiiTrigger,
  canonicalJsonStringify,
  computeAuditChecksum,
  sha256Hex,
} from "./hipaa_gdpr_zero_pii_consent_forms_schema";

export class IdempotencyConflictError extends Error {
  public readonly code = "IDEMPOTENCY_KEY_CONFLICT" as const;

  constructor(idempotencyKey: string) {
    super(`Idempotency-Key '${idempotencyKey}' was already used with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export class RebacDeniedError extends Error {
  public readonly code = "OWN19_REBAC_DENIED" as const;

  constructor(tenantId: string, formId: string) {
    super(`ReBAC denied consent dispatch for tenant '${tenantId}' on form '${formId}'`);
    this.name = "RebacDeniedError";
  }
}

export class AuditChecksumTamperError extends Error {
  public readonly code = "AUDIT_CHECKSUM_MISMATCH" as const;

  constructor(recordId: string) {
    super(`Audit checksum verification failed for state record '${recordId}'`);
    this.name = "AuditChecksumTamperError";
  }
}

export interface F07StateStoreLike {
  getByTenantAndIdempotencyKey(tenantId: string, idempotencyKey: string): F07StateRecord | undefined;
  upsert(record: F07StateRecord): void;
  listByTenant(tenantId: string): readonly F07StateRecord[];
}

export class InMemoryF07StateStore implements F07StateStoreLike {
  private readonly records = new Map<string, F07StateRecord>();

  public getByTenantAndIdempotencyKey(tenantId: string, idempotencyKey: string): F07StateRecord | undefined {
    return this.records.get(`${tenantId}::${idempotencyKey}`);
  }

  public upsert(record: F07StateRecord): void {
    this.records.set(`${record.tenant_id}::${record.idempotency_key}`, record);
  }

  public listByTenant(tenantId: string): readonly F07StateRecord[] {
    const out: F07StateRecord[] = [];
    for (const record of this.records.values()) {
      if (record.tenant_id === tenantId) {
        out.push(record);
      }
    }
    return out;
  }
}

export interface ConsentFormDispatchResult {
  readonly featureId: typeof F07_FEATURE_ID;
  readonly contractVersion: typeof F07_CONTRACT_VERSION;
  readonly entityName: typeof F07_ENTITY_NAME;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly replayed: boolean;
  readonly degradedFallback: boolean;
  readonly stateRecord: F07StateRecord;
  readonly cloudEvent: F07CloudEvent;
  readonly receipts: readonly TriggerDeliveryReceipt[];
  readonly metrics: {
    readonly triggerCount: number;
    readonly deliveredCount: number;
    readonly queuedFallbackCount: number;
    readonly dedupedCount: number;
    readonly totalDurationMs: number;
    readonly maxDispatchLagMs: number;
  };
}

const StoredDispatchEnvelopeSchema = z.object({
  requestHash: z.string().min(64),
  result: z.object({
    featureId: z.literal(F07_FEATURE_ID),
    contractVersion: z.literal(F07_CONTRACT_VERSION),
    entityName: z.literal(F07_ENTITY_NAME),
    tenantId: z.string().min(1),
    idempotencyKey: z.string().min(1),
    correlationId: z.string().min(1),
    degradedFallback: z.boolean(),
    cloudEvent: F07CloudEventSchema,
    receipts: z.array(TriggerDeliveryReceiptSchema),
    metrics: z.object({
      triggerCount: z.number().int().nonnegative(),
      deliveredCount: z.number().int().nonnegative(),
      queuedFallbackCount: z.number().int().nonnegative(),
      dedupedCount: z.number().int().nonnegative(),
      totalDurationMs: z.number().nonnegative(),
      maxDispatchLagMs: z.number().nonnegative(),
    }),
  }),
});

type StoredDispatchEnvelope = z.infer<typeof StoredDispatchEnvelopeSchema>;

export interface F07ProgressEvent {
  readonly index: number;
  readonly total: number;
  readonly receipt: TriggerDeliveryReceipt;
}

export interface HipaaGdprZeroPiiConsentFormsServiceConfig {
  readonly adapter?: HipaaGdprConsentDeliveryAdapter;
  readonly stateStore?: F07StateStoreLike;
  readonly now?: () => number;
}

export function verifyStateRecordChecksum(record: F07StateRecord): boolean {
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
  readonly status: F07StateStatus;
  readonly payloadJson: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}): F07StateRecord {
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

function parseStoredEnvelope(payloadJson: string): StoredDispatchEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    const validated = StoredDispatchEnvelopeSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export class HipaaGdprZeroPiiConsentFormsService {
  private readonly adapter: HipaaGdprConsentDeliveryAdapter;
  private readonly stateStore: F07StateStoreLike;
  private readonly now: () => number;

  constructor(config: HipaaGdprZeroPiiConsentFormsServiceConfig = {}) {
    this.adapter = config.adapter ?? new HipaaGdprConsentDeliveryAdapter();
    this.stateStore = config.stateStore ?? new InMemoryF07StateStore();
    this.now = config.now ?? (() => Date.now());
  }

  public getOpenTargetCircuitCount(): number {
    return this.adapter.countOpenTargetCircuits();
  }

  public getDurableFallbackQueue(tenantId: string): readonly DurableFallbackQueueItem[] {
    return this.adapter.getDurableFallbackQueue(tenantId);
  }

  public listTenantStateRecords(tenantId: string): readonly F07StateRecord[] {
    const records = this.stateStore.listByTenant(tenantId);
    for (const record of records) {
      if (!verifyStateRecordChecksum(record)) {
        throw new AuditChecksumTamperError(record.id);
      }
    }
    return records;
  }

  public async dispatchConsentForms(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
    readonly onProgress?: (event: F07ProgressEvent) => void;
  }): Promise<ConsentFormDispatchResult> {
    const startedAt = this.now();
    const request: ConsentFormDispatchRequest = ConsentFormDispatchRequestSchema.parse(params.rawPayload);

    assertValidOpenMlsContext(request.openMls);
    if (request.strictZeroPiiReject) {
      for (const trigger of request.triggers) {
        assertZeroPiiTrigger(trigger);
      }
    }

    const requestHash = sha256Hex(canonicalJsonStringify(request));
    const existing = this.stateStore.getByTenantAndIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return this.replayExistingRecord(existing, requestHash, params.idempotencyKey, params.onProgress);
    }

    const rebac = await this.adapter.verifyTenantRebac({
      tenantId: params.tenantId,
      formId: request.formId,
      action: "consent:dispatch",
    });
    if (!rebac.allowed) {
      throw new RebacDeniedError(params.tenantId, request.formId);
    }

    const recordId = `f07_${sha256Hex(`${params.tenantId}:${params.idempotencyKey}:${startedAt}`).slice(0, 20)}`;
    this.stateStore.upsert(
      buildStateRecord({
        id: recordId,
        tenantId: params.tenantId,
        idempotencyKey: params.idempotencyKey,
        status: "ENQUEUED",
        payloadJson: canonicalJsonStringify({ requestHash, phase: "ENQUEUED" }),
        createdAtMs: startedAt,
        updatedAtMs: this.now(),
      })
    );

    const receipts: TriggerDeliveryReceipt[] = [];
    let deliveredCount = 0;
    let queuedFallbackCount = 0;
    let dedupedCount = 0;
    let maxDispatchLagMs = 0;

    for (let i = 0; i < request.triggers.length; i += 1) {
      const trigger = request.triggers[i];
      const receipt = await this.adapter.dispatchTriggerResilient({
        tenantId: params.tenantId,
        formId: request.formId,
        regime: request.regime,
        trigger,
        maxRetries: request.maxRetries,
        correlationId: params.correlationId,
      });
      receipts.push(receipt);
      if (receipt.deliveryStatus === "DELIVERED") {
        deliveredCount += 1;
      } else if (receipt.deliveryStatus === "QUEUED_FALLBACK") {
        queuedFallbackCount += 1;
      } else {
        dedupedCount += 1;
      }
      if (receipt.dispatchLagMs > maxDispatchLagMs) {
        maxDispatchLagMs = receipt.dispatchLagMs;
      }
      params.onProgress?.({ index: i, total: request.triggers.length, receipt });
    }

    const finishedAt = this.now();
    const degradedFallback = rebac.degraded || queuedFallbackCount > 0;
    const finalStatus: F07StateStatus = degradedFallback ? "DEGRADED_FALLBACK" : "COMPLETED";

    const cloudEvent: F07CloudEvent = {
      specversion: "1.0",
      id: `ce_${sha256Hex(`${recordId}:${finishedAt}`).slice(0, 24)}`,
      type: F07_CLOUDEVENT_TYPE,
      source: F07_CLOUDEVENT_SOURCE,
      subject: `${params.tenantId}/${request.formId}`,
      time: new Date(finishedAt).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F07_FEATURE_ID,
        contractVersion: F07_CONTRACT_VERSION,
        tenantId: params.tenantId,
        formId: request.formId,
        regime: request.regime,
        triggerCount: request.triggers.length,
        deliveredCount,
        queuedFallbackCount,
        dedupedCount,
        degradedFallback,
        correlationId: params.correlationId,
      },
    };

    const resultCore: Omit<ConsentFormDispatchResult, "replayed" | "stateRecord"> = {
      featureId: F07_FEATURE_ID,
      contractVersion: F07_CONTRACT_VERSION,
      entityName: F07_ENTITY_NAME,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
      degradedFallback,
      cloudEvent,
      receipts,
      metrics: {
        triggerCount: request.triggers.length,
        deliveredCount,
        queuedFallbackCount,
        dedupedCount,
        totalDurationMs: Math.max(0, finishedAt - startedAt),
        maxDispatchLagMs,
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
    existing: F07StateRecord,
    requestHash: string,
    idempotencyKey: string,
    onProgress?: (event: F07ProgressEvent) => void
  ): ConsentFormDispatchResult {
    if (!verifyStateRecordChecksum(existing)) {
      throw new AuditChecksumTamperError(existing.id);
    }
    const envelope = parseStoredEnvelope(existing.payload_json);
    if (!envelope || envelope.requestHash !== requestHash) {
      throw new IdempotencyConflictError(idempotencyKey);
    }
    const receipts = envelope.result.receipts;
    for (let i = 0; i < receipts.length; i += 1) {
      onProgress?.({ index: i, total: receipts.length, receipt: receipts[i] });
    }
    return {
      ...envelope.result,
      replayed: true,
      stateRecord: existing,
    };
  }
}
