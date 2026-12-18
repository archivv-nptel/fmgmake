import { randomUUID } from "node:crypto";
import {
  type AdaptiveSamplingDecision,
  type CpuOverheadState,
  type OtelCollectorHealth,
  R07TelemetryOtelAdapter,
} from "./r07_telemetry_error_usage_metering_hook_adapter";
import {
  CLOUD_EVENT_SOURCE,
  CLOUD_EVENT_SPEC_VERSION,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_VERSION,
  type CollectorStatus,
  FEATURE_ID,
  OWNER_SERVICE,
  type SloWindowRecord,
  type TelemetryCloudEvent,
  type TelemetryIngestPayload,
  cloudEventEnvelopeSchema,
  sloWindowQuerySchema,
  telemetryIngestPayloadSchema,
} from "./r07_telemetry_error_usage_metering_hook_schema";

export class TelemetryHookError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "TelemetryHookError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class TenantAccessDeniedError extends TelemetryHookError {
  constructor(actorTenantId: string, targetTenantId: string) {
    super(
      403,
      "FORBIDDEN_CROSS_TENANT_ACCESS",
      `Cross-tenant access denied for tenant '${actorTenantId}' targeting '${targetTenantId}'`,
      { actorTenantId, targetTenantId }
    );
    this.name = "TenantAccessDeniedError";
  }
}

export class IdempotencyConflictError extends TelemetryHookError {
  constructor(idempotencyKey: string) {
    super(
      409,
      "IDEMPOTENCY_KEY_CONFLICT",
      `Idempotency key '${idempotencyKey}' was already used with a different payload`,
      { idempotencyKey }
    );
    this.name = "IdempotencyConflictError";
  }
}

export class TelemetryValidationError extends TelemetryHookError {
  constructor(message: string, details?: unknown) {
    super(422, "CONTRACT_VALIDATION_FAILED", message, details);
    this.name = "TelemetryValidationError";
  }
}

export interface TelemetryRequestContext {
  tenantId: string;
  actorId: string;
  correlationId: string;
  idempotencyKey?: string;
}

export interface RebacTenantAuthorizer {
  canAccessTenant(context: TelemetryRequestContext, targetTenantId: string): boolean;
}

export class StrictRebacTenantAuthorizer implements RebacTenantAuthorizer {
  public canAccessTenant(context: TelemetryRequestContext, targetTenantId: string): boolean {
    if (!context.tenantId.trim() || !context.actorId.trim() || !targetTenantId.trim()) {
      return false;
    }
    return context.tenantId === targetTenantId;
  }
}

export interface CloudEventPublisher {
  publish(event: TelemetryCloudEvent): Promise<void>;
}

export class InMemoryCloudEventPublisher implements CloudEventPublisher {
  private readonly events: TelemetryCloudEvent[] = [];

  public async publish(event: TelemetryCloudEvent): Promise<void> {
    this.events.push(event);
  }

  public listEvents(tenantId?: string): readonly TelemetryCloudEvent[] {
    if (!tenantId) {
      return [...this.events];
    }
    return this.events.filter((event) => event.tenantid === tenantId);
  }

  public clear(): void {
    this.events.length = 0;
  }
}

export interface TelemetryIngestResult {
  contractId: typeof CONTRACT_ID;
  contractVersion: typeof CONTRACT_VERSION;
  featureId: typeof FEATURE_ID;
  owner: typeof OWNER_SERVICE;
  exportId: string;
  tenantId: string;
  traceId: string;
  kind: TelemetryIngestPayload["kind"];
  occurredAt: string;
  sampling: AdaptiveSamplingDecision;
  cpuOverhead: CpuOverheadState;
  collectorStatus: CollectorStatus;
  fallbackBuffered: boolean;
  idempotentReplay: boolean;
  cloudEvent: TelemetryCloudEvent;
}

export interface SloWindowResponse {
  contractId: typeof CONTRACT_ID;
  contractVersion: typeof CONTRACT_VERSION;
  featureId: typeof FEATURE_ID;
  owner: typeof OWNER_SERVICE;
  sloWindow: SloWindowRecord;
  collectorHealth?: OtelCollectorHealth;
}

interface IdempotencyEntry {
  payloadHash: string;
  result: TelemetryIngestResult;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    const entries = Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b));
    for (const [key, entryValue] of entries) {
      sorted[key] = canonicalizeValue(entryValue);
    }
    return sorted;
  }
  return value;
}

function stableHashPayload(payload: unknown): string {
  return JSON.stringify(canonicalizeValue(payload));
}

export interface R07TelemetryOtelServiceOptions {
  adapter?: R07TelemetryOtelAdapter;
  authorizer?: RebacTenantAuthorizer;
  cloudEventPublisher?: CloudEventPublisher;
}

export class R07TelemetryOtelService {
  private readonly adapter: R07TelemetryOtelAdapter;
  private readonly authorizer: RebacTenantAuthorizer;
  private readonly cloudEventPublisher: CloudEventPublisher;
  private readonly idempotencyStore = new Map<string, IdempotencyEntry>();

  constructor(options: R07TelemetryOtelServiceOptions = {}) {
    this.adapter = options.adapter ?? new R07TelemetryOtelAdapter();
    this.authorizer = options.authorizer ?? new StrictRebacTenantAuthorizer();
    this.cloudEventPublisher = options.cloudEventPublisher ?? new InMemoryCloudEventPublisher();
  }

  public getAdapter(): R07TelemetryOtelAdapter {
    return this.adapter;
  }

  public getCloudEventPublisher(): CloudEventPublisher {
    return this.cloudEventPublisher;
  }

  public async ingest(context: TelemetryRequestContext, rawPayload: unknown): Promise<TelemetryIngestResult> {
    const parsed = telemetryIngestPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      throw new TelemetryValidationError(
        "Telemetry payload failed OWN-14 schema validation",
        parsed.error.issues
      );
    }
    const payload = parsed.data;

    // [SES-1] Strict ReBAC tenant isolation & cross-tenant IDOR denial
    if (!this.authorizer.canAccessTenant(context, payload.tenantId)) {
      throw new TenantAccessDeniedError(context.tenantId, payload.tenantId);
    }

    const scopedIdempotencyKey = context.idempotencyKey
      ? `${payload.tenantId}:${context.idempotencyKey}`
      : undefined;
    const payloadHash = scopedIdempotencyKey ? stableHashPayload(payload) : undefined;

    if (scopedIdempotencyKey && payloadHash) {
      const existing = this.idempotencyStore.get(scopedIdempotencyKey);
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          throw new IdempotencyConflictError(context.idempotencyKey ?? scopedIdempotencyKey);
        }
        return {
          ...existing.result,
          idempotentReplay: true,
        };
      }
    }

    const outcome = await this.adapter.ingest(payload);

    // [SES-3] CloudEvent emission
    const cloudEvent = cloudEventEnvelopeSchema.parse({
      specversion: CLOUD_EVENT_SPEC_VERSION,
      id: `evt_${randomUUID()}`,
      source: CLOUD_EVENT_SOURCE,
      type: CLOUD_EVENT_TYPE,
      datacontenttype: "application/json",
      time: new Date().toISOString(),
      subject: `${payload.tenantId}/${payload.kind}/${payload.traceId}`,
      tenantid: payload.tenantId,
      correlationid: context.correlationId,
      data: {
        contractId: CONTRACT_ID,
        contractVersion: CONTRACT_VERSION,
        featureId: FEATURE_ID,
        owner: OWNER_SERVICE,
        tenantId: payload.tenantId,
        traceId: payload.traceId,
        kind: payload.kind,
        sampled: outcome.sampling.sampled,
        samplingReason: outcome.sampling.reason,
        collectorStatus: outcome.collectorStatus,
        fallbackBuffered: outcome.fallbackBuffered,
        cpuOverheadPercent: outcome.cpuOverhead.currentPercent,
      },
    });

    await this.cloudEventPublisher.publish(cloudEvent);

    const result: TelemetryIngestResult = {
      contractId: CONTRACT_ID,
      contractVersion: CONTRACT_VERSION,
      featureId: FEATURE_ID,
      owner: OWNER_SERVICE,
      exportId: outcome.exportId,
      tenantId: payload.tenantId,
      traceId: payload.traceId,
      kind: payload.kind,
      occurredAt: outcome.occurredAt,
      sampling: outcome.sampling,
      cpuOverhead: outcome.cpuOverhead,
      collectorStatus: outcome.collectorStatus,
      fallbackBuffered: outcome.fallbackBuffered,
      idempotentReplay: false,
      cloudEvent,
    };

    if (scopedIdempotencyKey && payloadHash) {
      this.idempotencyStore.set(scopedIdempotencyKey, { payloadHash, result });
    }

    return result;
  }

  public async getSloWindow(context: TelemetryRequestContext, rawQuery: unknown): Promise<SloWindowResponse> {
    const parsed = sloWindowQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new TelemetryValidationError(
        "SLO window query failed OWN-14 schema validation",
        parsed.error.issues
      );
    }
    const query = parsed.data;

    // [SES-1] Strict ReBAC tenant isolation & cross-tenant IDOR denial
    if (!this.authorizer.canAccessTenant(context, query.tenantId)) {
      throw new TenantAccessDeniedError(context.tenantId, query.tenantId);
    }

    const sloWindow = await this.adapter.querySloWindow(query);
    const collectorHealth = query.includeHealth ? await this.adapter.checkCollectorHealth() : undefined;

    return {
      contractId: CONTRACT_ID,
      contractVersion: CONTRACT_VERSION,
      featureId: FEATURE_ID,
      owner: OWNER_SERVICE,
      sloWindow,
      collectorHealth,
    };
  }

  public reset(): void {
    this.idempotencyStore.clear();
    this.adapter.reset();
    if (this.cloudEventPublisher instanceof InMemoryCloudEventPublisher) {
      this.cloudEventPublisher.clear();
    }
  }
}
