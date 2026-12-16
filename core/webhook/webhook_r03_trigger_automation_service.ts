import { z } from "zod";
import {
  type FallbackWebhookQueueItem,
  SandboxedIsolateWebhookAdapter,
} from "./webhook_r03_trigger_automation_adapter";
import {
  type F08CloudEvent,
  F08CloudEventSchema,
  type F08StateRecord,
  type F08StateStatus,
  F08_CLOUDEVENT_SOURCE,
  F08_CLOUDEVENT_TYPE,
  F08_CONTRACT_VERSION,
  F08_ENTITY_NAME,
  F08_FEATURE_ID,
  type IsolateExecutionReceipt,
  IsolateExecutionReceiptSchema,
  type WebhookR03AutomationRequest,
  WebhookR03AutomationRequestSchema,
  assertAllowedCapabilities,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  sha256Hex,
} from "./webhook_r03_trigger_automation_schema";

export class IdempotencyConflictError extends Error {
  public readonly code = "IDEMPOTENCY_KEY_CONFLICT" as const;

  constructor(idempotencyKey: string) {
    super(`Idempotency-Key '${idempotencyKey}' was already used with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export class RebacDeniedError extends Error {
  public readonly code = "OWN19_REBAC_DENIED" as const;

  constructor(tenantId: string, automationId: string) {
    super(`ReBAC denied webhook execution for tenant '${tenantId}' on automation '${automationId}'`);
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

export interface F08StateStoreLike {
  getByTenantAndIdempotencyKey(tenantId: string, idempotencyKey: string): F08StateRecord | undefined;
  upsert(record: F08StateRecord): void;
  listByTenant(tenantId: string): readonly F08StateRecord[];
}

export class InMemoryF08StateStore implements F08StateStoreLike {
  private readonly records = new Map<string, F08StateRecord>();

  public getByTenantAndIdempotencyKey(tenantId: string, idempotencyKey: string): F08StateRecord | undefined {
    return this.records.get(`${tenantId}::${idempotencyKey}`);
  }

  public upsert(record: F08StateRecord): void {
    this.records.set(`${record.tenant_id}::${record.idempotency_key}`, record);
  }

  public listByTenant(tenantId: string): readonly F08StateRecord[] {
    const out: F08StateRecord[] = [];
    for (const record of this.records.values()) {
      if (record.tenant_id === tenantId) {
        out.push(record);
      }
    }
    return out;
  }
}

export interface WebhookR03AutomationResult {
  readonly featureId: typeof F08_FEATURE_ID;
  readonly contractVersion: typeof F08_CONTRACT_VERSION;
  readonly entityName: typeof F08_ENTITY_NAME;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly replayed: boolean;
  readonly degradedFallback: boolean;
  readonly stateRecord: F08StateRecord;
  readonly cloudEvent: F08CloudEvent;
  readonly receipts: readonly IsolateExecutionReceipt[];
  readonly metrics: {
    readonly triggerCount: number;
    readonly deliveredCount: number;
    readonly queuedFallbackCount: number;
    readonly quotaExceededCount: number;
    readonly containedCrashCount: number;
    readonly maxColdStartMs: number;
    readonly maxQuotaCheckMs: number;
    readonly totalDurationMs: number;
  };
}

const StoredAutomationEnvelopeSchema = z.object({
  requestHash: z.string().min(64),
  result: z.object({
    featureId: z.literal(F08_FEATURE_ID),
    contractVersion: z.literal(F08_CONTRACT_VERSION),
    entityName: z.literal(F08_ENTITY_NAME),
    tenantId: z.string().min(1),
    idempotencyKey: z.string().min(1),
    correlationId: z.string().min(1),
    degradedFallback: z.boolean(),
    cloudEvent: F08CloudEventSchema,
    receipts: z.array(IsolateExecutionReceiptSchema),
    metrics: z.object({
      triggerCount: z.number().int().nonnegative(),
      deliveredCount: z.number().int().nonnegative(),
      queuedFallbackCount: z.number().int().nonnegative(),
      quotaExceededCount: z.number().int().nonnegative(),
      containedCrashCount: z.number().int().nonnegative(),
      maxColdStartMs: z.number().nonnegative(),
      maxQuotaCheckMs: z.number().nonnegative(),
      totalDurationMs: z.number().nonnegative(),
    }),
  }),
});

type StoredAutomationEnvelope = z.infer<typeof StoredAutomationEnvelopeSchema>;

export interface F08ProgressEvent {
  readonly index: number;
  readonly total: number;
  readonly receipt: IsolateExecutionReceipt;
}

export interface WebhookR03TriggerAutomationServiceConfig {
  readonly adapter?: SandboxedIsolateWebhookAdapter;
  readonly stateStore?: F08StateStoreLike;
  readonly now?: () => number;
}

export function verifyF08StateRecordChecksum(record: F08StateRecord): boolean {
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
  readonly status: F08StateStatus;
  readonly payloadJson: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}): F08StateRecord {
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

function parseStoredEnvelope(payloadJson: string): StoredAutomationEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    const validated = StoredAutomationEnvelopeSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

function deriveFinalStatus(params: {
  readonly degradedFallback: boolean;
  readonly quotaExceededCount: number;
  readonly containedCrashCount: number;
}): F08StateStatus {
  if (params.degradedFallback) {
    return "DEGRADED_FALLBACK";
  }
  if (params.quotaExceededCount > 0 || params.containedCrashCount > 0) {
    return "PARTIAL_ISOLATE_FAILURE";
  }
  return "COMPLETED";
}

export class WebhookR03TriggerAutomationService {
  private readonly adapter: SandboxedIsolateWebhookAdapter;
  private readonly stateStore: F08StateStoreLike;
  private readonly now: () => number;

  constructor(config: WebhookR03TriggerAutomationServiceConfig = {}) {
    this.adapter = config.adapter ?? new SandboxedIsolateWebhookAdapter();
    this.stateStore = config.stateStore ?? new InMemoryF08StateStore();
    this.now = config.now ?? (() => Date.now());
  }

  public getFallbackQueue(tenantId: string): readonly FallbackWebhookQueueItem[] {
    return this.adapter.getFallbackQueue(tenantId);
  }

  public listTenantStateRecords(tenantId: string): readonly F08StateRecord[] {
    const records = this.stateStore.listByTenant(tenantId);
    for (const record of records) {
      if (!verifyF08StateRecordChecksum(record)) {
        throw new AuditChecksumTamperError(record.id);
      }
    }
    return records;
  }

  public async executeAutomation(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
    readonly onProgress?: (event: F08ProgressEvent) => void;
  }): Promise<WebhookR03AutomationResult> {
    const startedAt = this.now();
    const request: WebhookR03AutomationRequest = WebhookR03AutomationRequestSchema.parse(params.rawPayload);

    assertValidOpenMlsContext(request.openMls);
    for (const trigger of request.triggers) {
      assertAllowedCapabilities(trigger.requestedCapabilities);
    }

    const requestHash = sha256Hex(canonicalJsonStringify(request));
    const existing = this.stateStore.getByTenantAndIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return this.replayExistingRecord(existing, requestHash, params.idempotencyKey, params.onProgress);
    }

    const rebac = await this.adapter.verifyTenantRebac({
      tenantId: params.tenantId,
      automationId: request.automationId,
      action: "webhook:execute",
    });
    if (!rebac.allowed) {
      throw new RebacDeniedError(params.tenantId, request.automationId);
    }

    const recordId = `f08_${sha256Hex(`${params.tenantId}:${params.idempotencyKey}:${startedAt}`).slice(0, 20)}`;
    this.stateStore.upsert(
      buildStateRecord({
        id: recordId,
        tenantId: params.tenantId,
        idempotencyKey: params.idempotencyKey,
        status: "SCHEDULED",
        payloadJson: canonicalJsonStringify({ requestHash, phase: "SCHEDULED" }),
        createdAtMs: startedAt,
        updatedAtMs: this.now(),
      })
    );

    const receipts: IsolateExecutionReceipt[] = [];
    let deliveredCount = 0;
    let queuedFallbackCount = 0;
    let quotaExceededCount = 0;
    let containedCrashCount = 0;
    let maxColdStartMs = 0;
    let maxQuotaCheckMs = 0;

    for (let i = 0; i < request.triggers.length; i += 1) {
      const receipt = await this.adapter.executeInSandboxedIsolate({
        tenantId: params.tenantId,
        automationId: request.automationId,
        signingKeyId: request.signingKeyId,
        quota: request.quota,
        trigger: request.triggers[i],
        correlationId: params.correlationId,
      });
      receipts.push(receipt);

      if (receipt.executionStatus === "DELIVERED") {
        deliveredCount += 1;
      } else if (receipt.executionStatus === "QUEUED_FALLBACK") {
        queuedFallbackCount += 1;
      } else if (receipt.executionStatus === "QUOTA_EXCEEDED") {
        quotaExceededCount += 1;
      } else {
        containedCrashCount += 1;
      }

      if (receipt.coldStartMs > maxColdStartMs) {
        maxColdStartMs = receipt.coldStartMs;
      }
      if (receipt.quotaCheckMs > maxQuotaCheckMs) {
        maxQuotaCheckMs = receipt.quotaCheckMs;
      }
      params.onProgress?.({ index: i, total: request.triggers.length, receipt });
    }

    const finishedAt = this.now();
    const degradedFallback = rebac.degraded || queuedFallbackCount > 0;
    const finalStatus = deriveFinalStatus({
      degradedFallback,
      quotaExceededCount,
      containedCrashCount,
    });

    const cloudEvent: F08CloudEvent = {
      specversion: "1.0",
      id: `ce_${sha256Hex(`${recordId}:${finishedAt}`).slice(0, 24)}`,
      type: F08_CLOUDEVENT_TYPE,
      source: F08_CLOUDEVENT_SOURCE,
      subject: `${params.tenantId}/${request.automationId}`,
      time: new Date(finishedAt).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F08_FEATURE_ID,
        contractVersion: F08_CONTRACT_VERSION,
        tenantId: params.tenantId,
        automationId: request.automationId,
        triggerCount: request.triggers.length,
        deliveredCount,
        queuedFallbackCount,
        quotaExceededCount,
        containedCrashCount,
        degradedFallback,
        correlationId: params.correlationId,
      },
    };

    const resultCore: Omit<WebhookR03AutomationResult, "replayed" | "stateRecord"> = {
      featureId: F08_FEATURE_ID,
      contractVersion: F08_CONTRACT_VERSION,
      entityName: F08_ENTITY_NAME,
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
        quotaExceededCount,
        containedCrashCount,
        maxColdStartMs,
        maxQuotaCheckMs,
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
    existing: F08StateRecord,
    requestHash: string,
    idempotencyKey: string,
    onProgress?: (event: F08ProgressEvent) => void
  ): WebhookR03AutomationResult {
    if (!verifyF08StateRecordChecksum(existing)) {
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
