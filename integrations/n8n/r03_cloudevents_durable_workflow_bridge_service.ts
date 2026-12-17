import { randomUUID } from "node:crypto";
import type {
  CloudeventsOutboxStore,
  R03WorkflowBusTransport,
} from "./r03_cloudevents_durable_workflow_bridge_adapter";
import {
  type CloudEventV1Envelope,
  type DeliveryReceipt,
  type DispatchBatchRequest,
  type EnqueueWorkflowEventRequest,
  type OutboxRecord,
  type OutboxStatus,
  R22_F13_CLOUDEVENT_TYPE,
  R22_F13_CONTRACT_ID,
  R22_F13_CONTRACT_VERSION,
  R22_F13_DEFAULT_BASE_BACKOFF_MS,
  R22_F13_DEFAULT_MAX_ATTEMPTS,
  R22_F13_ENQUEUE_SLA_MS,
  R22_F13_FEATURE_ID,
  R22_F13_OUTBOX_TABLE,
  type ReplayDeadLetterRequest,
  buildBridgeCloudEvent,
  computeExponentialBackoffMs,
  validateCloudEventEnvelope,
} from "./r03_cloudevents_durable_workflow_bridge_schema";

export interface RebacActorContext {
  actorId: string;
  tenantId: string;
  roles: string[];
}

export type BridgePermission = "workflow:read" | "workflow:publish" | "workflow:replay";

const ROLE_PERMISSIONS: Readonly<Record<string, readonly BridgePermission[]>> = {
  admin: ["workflow:read", "workflow:publish", "workflow:replay"],
  operator: ["workflow:read", "workflow:publish", "workflow:replay"],
  service: ["workflow:read", "workflow:publish", "workflow:replay"],
  workflow_writer: ["workflow:read", "workflow:publish"],
  workflow_reader: ["workflow:read"],
};

export class BridgeDomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(message: string, statusCode: number, code: string, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class TenantIsolationError extends BridgeDomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 403, "TENANT_ISOLATION_VIOLATION", details);
  }
}

export class AuthorizationError extends BridgeDomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 403, "REBAC_PERMISSION_DENIED", details);
  }
}

export class ValidationError extends BridgeDomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 400, "OWN05_VALIDATION_FAILED", details);
  }
}

export class NotFoundError extends BridgeDomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 404, "OUTBOX_RECORD_NOT_FOUND", details);
  }
}

export type BridgeEventEmitter = (event: CloudEventV1Envelope) => void;

export interface R03BridgeServiceOptions {
  store: CloudeventsOutboxStore;
  transport: R03WorkflowBusTransport;
  now?: () => Date;
  monotonicNowMs?: () => number;
  onEmitCloudEvent?: BridgeEventEmitter;
}

export interface EnqueueWorkflowEventResult {
  featureId: typeof R22_F13_FEATURE_ID;
  contractId: typeof R22_F13_CONTRACT_ID;
  contractVersion: typeof R22_F13_CONTRACT_VERSION;
  outboxTable: typeof R22_F13_OUTBOX_TABLE;
  deduplicated: boolean;
  fallbackActivated: boolean;
  enqueueLatencyMs: number;
  slaTargetMs: typeof R22_F13_ENQUEUE_SLA_MS;
  slaMet: boolean;
  record: OutboxRecord;
  receipt: DeliveryReceipt | null;
  emittedEvent: CloudEventV1Envelope;
}

export interface DispatchBatchResult {
  featureId: typeof R22_F13_FEATURE_ID;
  contractId: typeof R22_F13_CONTRACT_ID;
  tenantId: string;
  busAvailable: boolean;
  processedCount: number;
  delivered: DeliveryReceipt[];
  retried: OutboxRecord[];
  deadLettered: OutboxRecord[];
  fallbackQueued: OutboxRecord[];
  emittedEvents: CloudEventV1Envelope[];
}

export interface TenantOutboxSummary {
  featureId: typeof R22_F13_FEATURE_ID;
  contractId: typeof R22_F13_CONTRACT_ID;
  contractVersion: typeof R22_F13_CONTRACT_VERSION;
  cloudEventType: typeof R22_F13_CLOUDEVENT_TYPE;
  outboxTable: typeof R22_F13_OUTBOX_TABLE;
  tenantId: string;
  counts: Record<OutboxStatus, number>;
  records: OutboxRecord[];
  receipts: DeliveryReceipt[];
  emittedEvents: CloudEventV1Envelope[];
}

export class R03CloudEventsWorkflowBridgeService {
  private readonly store: CloudeventsOutboxStore;
  private readonly transport: R03WorkflowBusTransport;
  private readonly now: () => Date;
  private readonly monotonicNowMs: () => number;
  private readonly onEmitCloudEvent?: BridgeEventEmitter;
  private readonly emittedEventsByTenant = new Map<string, CloudEventV1Envelope[]>();

  constructor(options: R03BridgeServiceOptions) {
    this.store = options.store;
    this.transport = options.transport;
    this.now = options.now ?? (() => new Date());
    this.monotonicNowMs = options.monotonicNowMs ?? (() => performance.now());
    this.onEmitCloudEvent = options.onEmitCloudEvent;
  }

  private assertTenantAndPermission(
    actor: RebacActorContext,
    targetTenantId: string,
    requiredPermission: BridgePermission
  ): void {
    if (actor.tenantId !== targetTenantId) {
      throw new TenantIsolationError("Cross-tenant access denied by ReBAC tenant isolation policy", {
        actorTenantId: actor.tenantId,
        targetTenantId,
      });
    }

    const hasPermission = actor.roles.some((role) => {
      const granted = ROLE_PERMISSIONS[role];
      return granted ? granted.includes(requiredPermission) : false;
    });

    if (!hasPermission) {
      throw new AuthorizationError(`Actor lacks required ReBAC permission: ${requiredPermission}`, {
        actorId: actor.actorId,
        requiredPermission,
      });
    }
  }

  private emitBridgeEvent(
    tenantId: string,
    subject: string,
    data: Record<string, unknown>,
    correlationId?: string
  ): CloudEventV1Envelope {
    const event = buildBridgeCloudEvent({
      id: `ce_f13_${randomUUID()}`,
      tenantId,
      time: this.now().toISOString(),
      subject,
      correlationId,
      data: {
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
        outboxTable: R22_F13_OUTBOX_TABLE,
        ...data,
      },
    });

    const list = this.emittedEventsByTenant.get(tenantId) ?? [];
    list.push(event);
    this.emittedEventsByTenant.set(tenantId, list);
    this.onEmitCloudEvent?.(event);
    return event;
  }

  public async enqueueEvent(
    actor: RebacActorContext,
    request: EnqueueWorkflowEventRequest
  ): Promise<EnqueueWorkflowEventResult> {
    this.assertTenantAndPermission(actor, request.tenantId, "workflow:publish");

    const validation = validateCloudEventEnvelope(request.envelope);
    if (!validation.valid || !validation.envelope) {
      throw new ValidationError("Invalid OWN-05 CloudEvents v1.0 envelope", {
        errors: validation.errors,
      });
    }

    if (validation.envelope.tenantid !== request.tenantId) {
      throw new TenantIsolationError("CloudEvent envelope tenantid does not match authenticated tenant", {
        requestTenantId: request.tenantId,
        envelopeTenantId: validation.envelope.tenantid,
      });
    }

    const startMs = this.monotonicNowMs();
    const createdIso = this.now().toISOString();

    const candidate: OutboxRecord = {
      outboxId: `obx_${randomUUID()}`,
      tableName: R22_F13_OUTBOX_TABLE,
      contractId: R22_F13_CONTRACT_ID,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      workflowTarget: request.workflowTarget,
      envelope: validation.envelope,
      status: "pending",
      attempts: 0,
      maxAttempts: request.maxAttempts ?? R22_F13_DEFAULT_MAX_ATTEMPTS,
      baseBackoffMs: request.baseBackoffMs ?? R22_F13_DEFAULT_BASE_BACKOFF_MS,
      enqueueLatencyMs: 0,
      slaMet: true,
      createdAt: createdIso,
      updatedAt: createdIso,
    };

    const insertResult = await this.store.insertAtomic(candidate);
    const enqueueLatencyMs = Number(Math.max(0, this.monotonicNowMs() - startMs).toFixed(3));
    const slaMet = enqueueLatencyMs < R22_F13_ENQUEUE_SLA_MS;

    if (!insertResult.created) {
      const existingReceipt = await this.store.getReceiptByOutboxId(insertResult.record.outboxId);
      const emittedEvent = this.emitBridgeEvent(
        request.tenantId,
        `outbox/${insertResult.record.outboxId}/deduplicated`,
        {
          lifecycle: "deduplicated",
          outboxId: insertResult.record.outboxId,
          idempotencyKey: request.idempotencyKey,
          status: insertResult.record.status,
        },
        validation.envelope.correlationid ?? validation.envelope.id
      );

      return {
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
        contractVersion: R22_F13_CONTRACT_VERSION,
        outboxTable: R22_F13_OUTBOX_TABLE,
        deduplicated: true,
        fallbackActivated: insertResult.record.status === "queued_fallback",
        enqueueLatencyMs,
        slaTargetMs: R22_F13_ENQUEUE_SLA_MS,
        slaMet,
        record: insertResult.record,
        receipt: existingReceipt,
        emittedEvent,
      };
    }

    let currentRecord = await this.store.updateRecord({
      ...insertResult.record,
      enqueueLatencyMs,
      slaMet,
      updatedAt: this.now().toISOString(),
    });

    let receipt: DeliveryReceipt | null = null;
    let fallbackActivated = false;

    const shouldDispatchNow = request.immediateDispatch ?? true;
    if (shouldDispatchNow) {
      const outcome = await this.dispatchSingleRecord(currentRecord);
      currentRecord = outcome.record;
      receipt = outcome.receipt;
      fallbackActivated = outcome.fallbackActivated;
    }

    const emittedEvent = this.emitBridgeEvent(
      request.tenantId,
      `outbox/${currentRecord.outboxId}/${currentRecord.status}`,
      {
        lifecycle: currentRecord.status,
        outboxId: currentRecord.outboxId,
        eventId: currentRecord.envelope.id,
        idempotencyKey: currentRecord.idempotencyKey,
        enqueueLatencyMs,
        slaMet,
        fallbackActivated,
        receiptId: receipt?.receiptId ?? null,
      },
      validation.envelope.correlationid ?? validation.envelope.id
    );

    return {
      featureId: R22_F13_FEATURE_ID,
      contractId: R22_F13_CONTRACT_ID,
      contractVersion: R22_F13_CONTRACT_VERSION,
      outboxTable: R22_F13_OUTBOX_TABLE,
      deduplicated: false,
      fallbackActivated,
      enqueueLatencyMs,
      slaTargetMs: R22_F13_ENQUEUE_SLA_MS,
      slaMet,
      record: currentRecord,
      receipt,
      emittedEvent,
    };
  }

  private async dispatchSingleRecord(record: OutboxRecord): Promise<{
    record: OutboxRecord;
    receipt: DeliveryReceipt | null;
    fallbackActivated: boolean;
  }> {
    const attemptIso = this.now().toISOString();
    const busAvailable = await this.transport.isAvailable();

    if (!busAvailable) {
      const fallbackRecord = await this.store.updateRecord({
        ...record,
        status: "queued_fallback",
        lastError: "R03 workflow bus unavailable; persisted in durable outbox fallback queue",
        updatedAt: attemptIso,
      });
      return {
        record: fallbackRecord,
        receipt: null,
        fallbackActivated: true,
      };
    }

    const nextAttempt = record.attempts + 1;
    const response = await this.transport.dispatch({
      outboxId: record.outboxId,
      tenantId: record.tenantId,
      workflowTarget: record.workflowTarget,
      idempotencyKey: record.idempotencyKey,
      envelope: record.envelope,
    });

    if (response.ok) {
      const deliveredIso = this.now().toISOString();
      const deliveredRecord = await this.store.updateRecord({
        ...record,
        status: "delivered",
        attempts: nextAttempt,
        lastAttemptAt: attemptIso,
        deliveredAt: deliveredIso,
        nextRetryAt: undefined,
        lastError: undefined,
        updatedAt: deliveredIso,
      });

      const receipt = await this.store.saveReceipt({
        receiptId: `rcpt_${randomUUID()}`,
        outboxId: deliveredRecord.outboxId,
        eventId: deliveredRecord.envelope.id,
        tenantId: deliveredRecord.tenantId,
        workflowTarget: deliveredRecord.workflowTarget,
        workflowExecutionId: response.workflowExecutionId ?? `r03_exec_${randomUUID()}`,
        busResponseStatus: response.statusCode,
        deliveredAt: deliveredIso,
        attemptNumber: nextAttempt,
      });

      return {
        record: deliveredRecord,
        receipt,
        fallbackActivated: false,
      };
    }

    const shouldDeadLetter = !response.retryable || nextAttempt >= record.maxAttempts;
    if (shouldDeadLetter) {
      const dlqIso = this.now().toISOString();
      const dlqRecord = await this.store.updateRecord({
        ...record,
        status: "dead_letter",
        attempts: nextAttempt,
        lastAttemptAt: attemptIso,
        deadLetteredAt: dlqIso,
        nextRetryAt: undefined,
        lastError: response.errorMessage ?? `Dispatch failed with HTTP ${response.statusCode}`,
        updatedAt: dlqIso,
      });
      return {
        record: dlqRecord,
        receipt: null,
        fallbackActivated: false,
      };
    }

    const backoffMs = computeExponentialBackoffMs(nextAttempt, record.baseBackoffMs);
    const nextRetryAt = new Date(this.now().getTime() + backoffMs).toISOString();
    const retryingRecord = await this.store.updateRecord({
      ...record,
      status: "retrying",
      attempts: nextAttempt,
      lastAttemptAt: attemptIso,
      nextRetryAt,
      lastError: response.errorMessage ?? `Transient dispatch failure HTTP ${response.statusCode}`,
      updatedAt: this.now().toISOString(),
    });

    return {
      record: retryingRecord,
      receipt: null,
      fallbackActivated: false,
    };
  }

  public async dispatchPendingBatch(
    actor: RebacActorContext,
    request: DispatchBatchRequest
  ): Promise<DispatchBatchResult> {
    this.assertTenantAndPermission(actor, request.tenantId, "workflow:replay");

    const nowIso = this.now().toISOString();
    const busAvailable = await this.transport.isAvailable();
    const candidates = await this.store.listDispatchable(
      request.tenantId,
      nowIso,
      request.batchSize,
      request.includeFallback
    );

    const delivered: DeliveryReceipt[] = [];
    const retried: OutboxRecord[] = [];
    const deadLettered: OutboxRecord[] = [];
    const fallbackQueued: OutboxRecord[] = [];
    const emittedEvents: CloudEventV1Envelope[] = [];

    for (const candidate of candidates) {
      const outcome = await this.dispatchSingleRecord(candidate);
      if (outcome.receipt) {
        delivered.push(outcome.receipt);
      } else if (outcome.record.status === "queued_fallback") {
        fallbackQueued.push(outcome.record);
      } else if (outcome.record.status === "dead_letter") {
        deadLettered.push(outcome.record);
      } else if (outcome.record.status === "retrying") {
        retried.push(outcome.record);
      }

      const bridgeEvent = this.emitBridgeEvent(
        request.tenantId,
        `outbox/${outcome.record.outboxId}/batch_${outcome.record.status}`,
        {
          lifecycle: outcome.record.status,
          outboxId: outcome.record.outboxId,
          attempts: outcome.record.attempts,
          nextRetryAt: outcome.record.nextRetryAt ?? null,
          receiptId: outcome.receipt?.receiptId ?? null,
        },
        outcome.record.envelope.correlationid ?? outcome.record.envelope.id
      );
      emittedEvents.push(bridgeEvent);
    }

    return {
      featureId: R22_F13_FEATURE_ID,
      contractId: R22_F13_CONTRACT_ID,
      tenantId: request.tenantId,
      busAvailable,
      processedCount: candidates.length,
      delivered,
      retried,
      deadLettered,
      fallbackQueued,
      emittedEvents,
    };
  }

  public async replayDeadLetter(
    actor: RebacActorContext,
    request: ReplayDeadLetterRequest
  ): Promise<{
    record: OutboxRecord;
    receipt: DeliveryReceipt | null;
    emittedEvent: CloudEventV1Envelope;
  }> {
    this.assertTenantAndPermission(actor, request.tenantId, "workflow:replay");

    const existing = await this.store.findById(request.outboxId);
    if (!existing) {
      throw new NotFoundError("Outbox record not found", {
        outboxId: request.outboxId,
      });
    }

    if (existing.tenantId !== actor.tenantId) {
      throw new TenantIsolationError("Cross-tenant DLQ replay denied by ReBAC tenant isolation policy", {
        actorTenantId: actor.tenantId,
        outboxId: request.outboxId,
      });
    }

    if (existing.status !== "dead_letter") {
      throw new ValidationError("Only dead_letter outbox records can be replayed via replay_dlq", {
        outboxId: existing.outboxId,
        currentStatus: existing.status,
      });
    }

    const resetIso = this.now().toISOString();
    let updated = await this.store.updateRecord({
      ...existing,
      status: "pending",
      attempts: 0,
      nextRetryAt: undefined,
      deadLetteredAt: undefined,
      lastError: undefined,
      updatedAt: resetIso,
    });

    let receipt: DeliveryReceipt | null = null;
    if (request.immediateDispatch) {
      const outcome = await this.dispatchSingleRecord(updated);
      updated = outcome.record;
      receipt = outcome.receipt;
    }

    const emittedEvent = this.emitBridgeEvent(
      actor.tenantId,
      `outbox/${updated.outboxId}/dlq_replayed`,
      {
        lifecycle: "dlq_replayed",
        outboxId: updated.outboxId,
        status: updated.status,
        receiptId: receipt?.receiptId ?? null,
      },
      updated.envelope.correlationid ?? updated.envelope.id
    );

    return {
      record: updated,
      receipt,
      emittedEvent,
    };
  }

  public async getOutboxRecord(
    actor: RebacActorContext,
    outboxId: string
  ): Promise<{ record: OutboxRecord; receipt: DeliveryReceipt | null }> {
    this.assertTenantAndPermission(actor, actor.tenantId, "workflow:read");

    const record = await this.store.findById(outboxId);
    if (!record) {
      throw new NotFoundError("Outbox record not found", { outboxId });
    }

    if (record.tenantId !== actor.tenantId) {
      throw new TenantIsolationError("Cross-tenant outbox lookup denied by ReBAC tenant isolation policy", {
        actorTenantId: actor.tenantId,
        outboxId,
      });
    }

    const receipt = await this.store.getReceiptByOutboxId(outboxId);
    return { record, receipt };
  }

  public async listTenantOutbox(
    actor: RebacActorContext,
    tenantId: string,
    status?: OutboxStatus
  ): Promise<TenantOutboxSummary> {
    this.assertTenantAndPermission(actor, tenantId, "workflow:read");

    const allRecords = await this.store.listByTenant(tenantId);
    const counts: Record<OutboxStatus, number> = {
      pending: 0,
      queued_fallback: 0,
      retrying: 0,
      delivered: 0,
      dead_letter: 0,
    };

    for (const item of allRecords) {
      counts[item.status] += 1;
    }

    const records = status ? allRecords.filter((item) => item.status === status) : allRecords;
    const receipts = await this.store.listReceiptsByTenant(tenantId);

    return {
      featureId: R22_F13_FEATURE_ID,
      contractId: R22_F13_CONTRACT_ID,
      contractVersion: R22_F13_CONTRACT_VERSION,
      cloudEventType: R22_F13_CLOUDEVENT_TYPE,
      outboxTable: R22_F13_OUTBOX_TABLE,
      tenantId,
      counts,
      records,
      receipts,
      emittedEvents: this.getEmittedCloudEvents(tenantId),
    };
  }

  public getEmittedCloudEvents(tenantId: string): CloudEventV1Envelope[] {
    const events = this.emittedEventsByTenant.get(tenantId) ?? [];
    return events.map((event) => structuredClone(event));
  }
}
