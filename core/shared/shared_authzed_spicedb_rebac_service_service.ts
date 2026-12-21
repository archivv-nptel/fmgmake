import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  type FmgmakeCoreF01StateRecord,
  type FmgmakeCoreF01Status,
  OWN19_CLOUDEVENT_SPECVERSION,
  OWN19_CLOUDEVENT_TYPE,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  type OpenMlsRoomMetadata,
  type OpenMlsValidationResult,
  type Own19CloudEvent,
  type Own19PermissionCheckPayload,
  type Own19RelationshipMutation,
  SES3_OTEL_RING_BUFFER_CAPACITY,
  type Ses2ErrorEnvelope,
} from "./contracts/own19_rebac_openmls_v1";
import {
  type CompiledPolicyDag,
  DagValidationError,
  OpenMlsDowngradeError,
  type SharedRebacOperation,
  SharedRebacRequestSchema,
  canonicalizeJson,
  computeAuditChecksum,
  sha256Hex,
  validateAndCompilePolicyDag,
  validateOpenMlsNoDowngrade,
} from "./shared_authzed_spicedb_rebac_service_schema";

// ============================================================================
// Decoupled Adapter Port (implemented by Agent 2's SpiceDB/Authzed Adapter)
// ============================================================================

export interface CheckPermissionAdapterResult {
  readonly allowed: boolean;
  readonly zedToken: string;
  readonly cached: boolean;
  readonly degradedFallbackUsed: boolean;
  readonly providerCode?: string;
}

export interface WriteRelationshipsAdapterResult {
  readonly writtenCount: number;
  readonly zedToken: string;
  readonly degradedFallbackUsed: false;
}

export interface HealthProbeAdapterResult {
  readonly healthy: boolean;
  readonly circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  readonly latencyMs: number;
  readonly degradedFallbackUsed: boolean;
}

export interface SharedRebacAdapterPort {
  checkPermission(input: {
    tenantId: string;
    check: Own19PermissionCheckPayload;
    correlationId: string;
  }): Promise<CheckPermissionAdapterResult>;

  writeRelationships(input: {
    tenantId: string;
    updates: ReadonlyArray<Own19RelationshipMutation>;
    correlationId: string;
  }): Promise<WriteRelationshipsAdapterResult>;

  validateE2eeRoom(input: {
    tenantId: string;
    room: OpenMlsRoomMetadata;
    correlationId: string;
  }): Promise<OpenMlsValidationResult>;

  probeHealth(correlationId: string): Promise<HealthProbeAdapterResult>;
}

// ============================================================================
// Persistence: fmgmake_core_f01_state_f01
// ============================================================================

export const FMGMAKE_CORE_F01_STATE_SQL_DDL = `CREATE TABLE IF NOT EXISTS fmgmake_core_f01_state_f01 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  audit_checksum TEXT NOT NULL,
  CONSTRAINT uq_fmgmake_core_f01_tenant_idempotency UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_fmgmake_core_f01_tenant_id
  ON fmgmake_core_f01_state_f01 (tenant_id);`;

export interface F01StateStore {
  getByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<FmgmakeCoreF01StateRecord | null>;
  getById(id: string, tenantId: string): Promise<FmgmakeCoreF01StateRecord | null>;
  upsert(record: FmgmakeCoreF01StateRecord, previousChecksum?: string): Promise<FmgmakeCoreF01StateRecord>;
  advanceRoom?(room: OpenMlsRoomMetadata): Promise<void>;
  listByTenant(tenantId: string, limit?: number): Promise<ReadonlyArray<FmgmakeCoreF01StateRecord>>;
}

function makeTenantIdempotencyCompositeKey(tenantId: string, idempotencyKey: string): string {
  return `${tenantId}\u0000${idempotencyKey}`;
}

export class InMemoryF01StateStore implements F01StateStore {
  private readonly recordsById = new Map<string, FmgmakeCoreF01StateRecord>();
  private readonly idByTenantKey = new Map<string, string>();

  public async getByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<FmgmakeCoreF01StateRecord | null> {
    const compositeKey = makeTenantIdempotencyCompositeKey(tenantId, idempotencyKey);
    const id = this.idByTenantKey.get(compositeKey);
    if (id === undefined) {
      return null;
    }
    const record = this.recordsById.get(id);
    return record === undefined ? null : { ...record };
  }

  public async getById(id: string, tenantId: string): Promise<FmgmakeCoreF01StateRecord | null> {
    const record = this.recordsById.get(id);
    return record?.tenant_id === tenantId ? { ...record } : null;
  }

  public async upsert(record: FmgmakeCoreF01StateRecord): Promise<FmgmakeCoreF01StateRecord> {
    const copy: FmgmakeCoreF01StateRecord = { ...record };
    const compositeKey = makeTenantIdempotencyCompositeKey(copy.tenant_id, copy.idempotency_key);
    this.recordsById.set(copy.id, copy);
    this.idByTenantKey.set(compositeKey, copy.id);
    return { ...copy };
  }

  public async listByTenant(
    tenantId: string,
    limit?: number
  ): Promise<ReadonlyArray<FmgmakeCoreF01StateRecord>> {
    const matches: FmgmakeCoreF01StateRecord[] = [];
    const maxItems =
      limit !== undefined && Number.isFinite(limit) && limit >= 0
        ? Math.floor(limit)
        : Number.POSITIVE_INFINITY;

    for (const record of this.recordsById.values()) {
      if (record.tenant_id === tenantId) {
        matches.push({ ...record });
        if (matches.length >= maxItems) {
          break;
        }
      }
    }

    return matches;
  }

  public clear(): void {
    this.recordsById.clear();
    this.idByTenantKey.clear();
  }
}

// ============================================================================
// [SES-3] Non-Blocking OTel Span Ring Buffer & Static Local Feature Flags
// ============================================================================

export const F01_STATIC_FEATURE_FLAGS = Object.freeze({
  rebacReadCacheEnabled: true,
  localRbacFallbackEnabled: true,
  openMlsStrictNoDowngrade: true,
  sseProgressStreamingEnabled: true,
  otelRingBufferCapacity: 1000,
} as const);

export type F01FeatureFlags = {
  readonly rebacReadCacheEnabled: boolean;
  readonly localRbacFallbackEnabled: boolean;
  readonly openMlsStrictNoDowngrade: boolean;
  readonly sseProgressStreamingEnabled: boolean;
  readonly otelRingBufferCapacity: number;
};

export interface OtelSpanRecord {
  readonly traceId: string;
  readonly spanId: string;
  readonly name: string;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly status: "OK" | "DEGRADED" | "ERROR";
  readonly startTimeIso: string;
  readonly durationMs: number;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}

export class OtelSpanRingBuffer {
  private readonly maxCapacity: number;
  private readonly buffer: Array<OtelSpanRecord | undefined>;
  private writeIndex = 0;
  private count = 0;
  private dropped = 0;

  public constructor(capacity: number = SES3_OTEL_RING_BUFFER_CAPACITY) {
    const resolvedCapacity =
      Number.isInteger(capacity) && capacity > 0 ? capacity : F01_STATIC_FEATURE_FLAGS.otelRingBufferCapacity;
    this.maxCapacity = resolvedCapacity;
    this.buffer = Array.from<OtelSpanRecord | undefined>({
      length: resolvedCapacity,
    });
  }

  public record(span: OtelSpanRecord): void {
    if (this.count === this.maxCapacity) {
      this.dropped += 1;
    } else {
      this.count += 1;
    }
    this.buffer[this.writeIndex] = span;
    this.writeIndex = (this.writeIndex + 1) % this.maxCapacity;
  }

  public snapshot(): ReadonlyArray<OtelSpanRecord> {
    if (this.count === 0) {
      return [];
    }
    const result: OtelSpanRecord[] = [];
    const startIndex = this.count < this.maxCapacity ? 0 : this.writeIndex;

    for (let i = 0; i < this.count; i += 1) {
      const idx = (startIndex + i) % this.maxCapacity;
      const item = this.buffer[idx];
      if (item !== undefined) {
        result.push(item);
      }
    }
    return result;
  }

  public size(): number {
    return this.count;
  }

  public capacity(): number {
    return this.maxCapacity;
  }

  public droppedCount(): number {
    return this.dropped;
  }

  public clear(): void {
    this.buffer.fill(undefined);
    this.writeIndex = 0;
    this.count = 0;
    this.dropped = 0;
  }
}

// ============================================================================
// Domain Errors
// ============================================================================

export class TenantIsolationError extends Error {
  public readonly httpStatus = 403 as const;
  public readonly code = "F01_TENANT_ISOLATION_VIOLATION" as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "TenantIsolationError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class IdempotencyConflictError extends Error {
  public readonly httpStatus = 409 as const;
  public readonly code = "F01_IDEMPOTENCY_KEY_CONFLICT" as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "IdempotencyConflictError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class SchemaValidationError extends Error {
  public readonly httpStatus = 400 as const;
  public readonly code = "F01_SCHEMA_VALIDATION_ERROR" as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "SchemaValidationError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class StateTransitionError extends Error {
  public readonly httpStatus = 500 as const;
  public readonly code = "F01_INVALID_STATE_TRANSITION" as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "StateTransitionError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ============================================================================
// Deterministic State Machine Transition Table
// ============================================================================

export const F01_STATE_TRANSITIONS: Readonly<
  Record<FmgmakeCoreF01Status, ReadonlyArray<FmgmakeCoreF01Status>>
> = Object.freeze({
  PENDING: ["VALIDATED", "FAILED"],
  VALIDATED: ["COMPILED", "FAILED"],
  COMPILED: ["EXECUTING", "FAILED"],
  EXECUTING: ["COMPLETED", "DEGRADED_COMPLETED", "FAILED"],
  COMPLETED: [],
  DEGRADED_COMPLETED: [],
  FAILED: [],
});

export function assertValidTransition(from: FmgmakeCoreF01Status, to: FmgmakeCoreF01Status): void {
  const allowed = F01_STATE_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new StateTransitionError(`Invalid F01 state transition: "${from}" -> "${to}"`, {
      from,
      to,
      allowedTargets: allowed,
    });
  }
}

// ============================================================================
// Service Execution, Streaming & Observability Types
// ============================================================================

export type F01OperationOutcome =
  | CheckPermissionAdapterResult
  | WriteRelationshipsAdapterResult
  | CompiledPolicyDag
  | OpenMlsValidationResult
  | HealthProbeAdapterResult
  | null;

export interface F01ProgressEvent {
  readonly event: "state_transition";
  readonly status: FmgmakeCoreF01Status;
  readonly recordId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly auditChecksum: string;
  readonly correlationId: string;
  readonly timestamp: string;
}

export interface F01ExecutionInput {
  readonly authenticatedTenantId: string;
  readonly idempotencyKey: string;
  readonly rawBody: unknown;
  readonly correlationId?: string;
  readonly onProgress?: (event: F01ProgressEvent) => void;
}

export interface F01ExecutionResult {
  readonly httpStatus: number;
  readonly state: FmgmakeCoreF01StateRecord;
  readonly result: F01OperationOutcome;
  readonly cloudEvent: Own19CloudEvent;
  readonly replayed: boolean;
  readonly degradedFallbackUsed: boolean;
  readonly correlationId: string;
  readonly errorEnvelope?: Ses2ErrorEnvelope;
}

export type F01SseFrame =
  | {
      readonly event: "state_transition";
      readonly data: F01ProgressEvent;
    }
  | {
      readonly event: "cloudevent";
      readonly data: Own19CloudEvent;
    }
  | {
      readonly event: "error";
      readonly data: Ses2ErrorEnvelope;
    }
  | {
      readonly event: "done";
      readonly data: {
        readonly correlationId: string;
        readonly httpStatus: number;
        readonly status: FmgmakeCoreF01Status | "REJECTED";
        readonly replayed: boolean;
      };
    };

export interface F01ObservabilitySnapshot {
  readonly contractId: string;
  readonly milestone: string;
  readonly owner: string;
  readonly featureFlags: F01FeatureFlags;
  readonly otelRingBuffer: {
    readonly capacity: number;
    readonly size: number;
    readonly droppedCount: number;
    readonly spans: ReadonlyArray<OtelSpanRecord>;
  };
}

export interface SharedAuthzedRebacServiceConfig {
  readonly adapter: SharedRebacAdapterPort;
  readonly store?: F01StateStore;
  readonly spanBuffer?: OtelSpanRingBuffer;
  readonly featureFlags?: Partial<typeof F01_STATIC_FEATURE_FLAGS>;
}

interface StoredPayloadEnvelope {
  readonly previousChecksum?: string;
  readonly requestDigest: string;
  readonly operation: SharedRebacOperation["operation"];
  readonly httpStatus: number;
  readonly degradedFallbackUsed: boolean;
  readonly correlationId: string;
  readonly result: F01OperationOutcome;
  readonly cloudEvent?: Own19CloudEvent;
  readonly errorEnvelope?: Ses2ErrorEnvelope;
}

interface InFlightExecutionEntry {
  readonly requestDigest: string;
  readonly promise: Promise<F01ExecutionResult>;
}

const VALID_SHARED_REBAC_OPERATIONS: ReadonlySet<string> = new Set<string>([
  "check_permission",
  "write_relationships",
  "compile_policy_dag",
  "validate_e2ee_room",
  "health_probe",
]);

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoredPayloadEnvelope(val: unknown): val is StoredPayloadEnvelope {
  if (!isRecordObject(val)) {
    return false;
  }

  return (
    typeof val["requestDigest"] === "string" &&
    typeof val["operation"] === "string" &&
    VALID_SHARED_REBAC_OPERATIONS.has(val["operation"]) &&
    typeof val["httpStatus"] === "number" &&
    typeof val["degradedFallbackUsed"] === "boolean" &&
    typeof val["correlationId"] === "string" &&
    "result" in val
  );
}

// ============================================================================
// SharedAuthzedRebacService
// ============================================================================

export class SharedAuthzedRebacService {
  private readonly adapter: SharedRebacAdapterPort;
  private readonly store: F01StateStore;
  private readonly spanBuffer: OtelSpanRingBuffer;
  private readonly featureFlags: F01FeatureFlags;
  private readonly inFlight = new Map<string, InFlightExecutionEntry>();
  private readonly knownOpenMlsRooms = new Map<string, OpenMlsRoomMetadata>();

  public constructor(config: SharedAuthzedRebacServiceConfig) {
    this.adapter = config.adapter;
    this.featureFlags = Object.freeze({
      rebacReadCacheEnabled:
        config.featureFlags?.rebacReadCacheEnabled ?? F01_STATIC_FEATURE_FLAGS.rebacReadCacheEnabled,
      localRbacFallbackEnabled:
        config.featureFlags?.localRbacFallbackEnabled ?? F01_STATIC_FEATURE_FLAGS.localRbacFallbackEnabled,
      openMlsStrictNoDowngrade:
        config.featureFlags?.openMlsStrictNoDowngrade ?? F01_STATIC_FEATURE_FLAGS.openMlsStrictNoDowngrade,
      sseProgressStreamingEnabled:
        config.featureFlags?.sseProgressStreamingEnabled ??
        F01_STATIC_FEATURE_FLAGS.sseProgressStreamingEnabled,
      otelRingBufferCapacity:
        config.featureFlags?.otelRingBufferCapacity ?? F01_STATIC_FEATURE_FLAGS.otelRingBufferCapacity,
    });
    this.store = config.store ?? new InMemoryF01StateStore();
    this.spanBuffer = config.spanBuffer ?? new OtelSpanRingBuffer(this.featureFlags.otelRingBufferCapacity);
  }

  public async execute(input: F01ExecutionInput): Promise<F01ExecutionResult> {
    const authenticatedTenantId = input.authenticatedTenantId.trim();
    if (authenticatedTenantId.length === 0) {
      throw new TenantIsolationError("Authenticated tenant identifier is required");
    }

    const idempotencyKey = input.idempotencyKey.trim();
    // Reject invalid PostgreSQL text before a lookup or a shared write statement.
    if (
      idempotencyKey.length === 0 ||
      idempotencyKey.length > 256 ||
      idempotencyKey.includes("\0") ||
      !idempotencyKey.isWellFormed()
    ) {
      throw new SchemaValidationError(
        "Idempotency key must contain 1 to 256 valid Unicode characters without NUL",
        {
          field: "idempotencyKey",
        }
      );
    }

    // Step 1: Parse & validate rawBody with SharedRebacRequestSchema
    const parsedResult = SharedRebacRequestSchema.safeParse(input.rawBody);
    if (!parsedResult.success) {
      throw new SchemaValidationError("Request payload failed SharedRebacRequestSchema validation", {
        issues: parsedResult.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    const parsed = parsedResult.data;
    const correlationId = input.correlationId?.trim() || parsed.correlation_id || randomUUID();

    // Step 2: Strict tenant isolation (before touching any state)
    if (parsed.tenant_id !== authenticatedTenantId) {
      throw new TenantIsolationError(
        `Tenant isolation violation: request tenant_id "${parsed.tenant_id}" does not match authenticated tenant "${authenticatedTenantId}"`,
        {
          authenticatedTenantId,
          requestedTenantId: parsed.tenant_id,
          correlationId,
        }
      );
    }

    if (parsed.payload.operation === "check_permission") {
      const { consistency, zedToken } = parsed.payload;
      const requiresRevision = consistency === "at_least_as_fresh" || consistency === "at_exact_snapshot";
      if (requiresRevision !== Boolean(zedToken))
        throw new SchemaValidationError("Invalid revision for consistency mode");
    }
    const attachedOpenMls = this.extractOpenMlsMetadata(parsed.payload);
    if (attachedOpenMls !== undefined && attachedOpenMls.tenantId !== authenticatedTenantId) {
      throw new TenantIsolationError(
        `Tenant isolation violation: OpenMLS metadata tenantId "${attachedOpenMls.tenantId}" does not match authenticated tenant "${authenticatedTenantId}"`,
        {
          authenticatedTenantId,
          openMlsTenantId: attachedOpenMls.tenantId,
          roomId: attachedOpenMls.roomId,
          correlationId,
        }
      );
    }

    // Step 3: Canonical request digest
    const requestDigest = sha256Hex(canonicalizeJson(parsed.payload));

    // Step 4: Idempotency deduplication & concurrency safety
    const compositeKey = makeTenantIdempotencyCompositeKey(authenticatedTenantId, idempotencyKey);

    const activeExecution = this.inFlight.get(compositeKey);
    if (activeExecution !== undefined) {
      if (activeExecution.requestDigest !== requestDigest) {
        throw new IdempotencyConflictError(
          `Idempotency key "${idempotencyKey}" is already in flight with a different payload digest`,
          {
            tenantId: authenticatedTenantId,
            idempotencyKey,
            correlationId,
          }
        );
      }
      const sharedResult = await activeExecution.promise;
      return {
        ...sharedResult,
        replayed: true,
      };
    }

    // Register synchronously before any await to prevent TOCTOU races on concurrent identical keys
    const executionPromise = (async (): Promise<F01ExecutionResult> => {
      const existingRecord = await this.store.getByTenantAndIdempotencyKey(
        authenticatedTenantId,
        idempotencyKey
      );

      if (existingRecord !== null) {
        if (
          !this.verifyCheckpoint(existingRecord, authenticatedTenantId) ||
          existingRecord.idempotency_key !== idempotencyKey
        ) {
          throw new IdempotencyConflictError("Checkpoint does not belong to this request");
        }
        if (F01_STATE_TRANSITIONS[existingRecord.status].length) {
          throw new IdempotencyConflictError("Execution is already in progress");
        }
        return this.replayFromStoredRecord(existingRecord, requestDigest, correlationId);
      }

      return this.runStateMachine({
        authenticatedTenantId,
        idempotencyKey,
        operation: parsed.payload,
        requestDigest,
        correlationId,
        onProgress: input.onProgress,
      });
    })();

    this.inFlight.set(compositeKey, {
      requestDigest,
      promise: executionPromise,
    });

    try {
      return await executionPromise;
    } finally {
      this.inFlight.delete(compositeKey);
    }
  }

  public async getStateForTenant(
    authenticatedTenantId: string,
    query: { readonly id?: string; readonly idempotencyKey?: string }
  ): Promise<FmgmakeCoreF01StateRecord | null> {
    const tenantId = authenticatedTenantId.trim();
    if (tenantId.length === 0) {
      throw new TenantIsolationError("Authenticated tenant identifier is required");
    }

    if (query.id !== undefined && query.id.trim().length > 0) {
      const record = await this.store.getById(query.id.trim(), tenantId);
      return this.verifyCheckpoint(record, tenantId);
    }

    if (query.idempotencyKey?.trim()) {
      const record = await this.store.getByTenantAndIdempotencyKey(tenantId, query.idempotencyKey.trim());
      return this.verifyCheckpoint(record, tenantId);
    }

    return null;
  }

  public async *streamExecution(input: Omit<F01ExecutionInput, "onProgress">): AsyncGenerator<F01SseFrame> {
    const queue: F01SseFrame[] = [];
    let notifyNext: (() => void) | null = null;
    const streamState = { finished: false };

    const pushFrame = (frame: F01SseFrame): void => {
      queue.push(frame);
      if (notifyNext !== null) {
        const wake = notifyNext;
        notifyNext = null;
        wake();
      }
    };

    const run = async (): Promise<void> => {
      try {
        const executionResult = await this.execute({
          ...input,
          onProgress: this.featureFlags.sseProgressStreamingEnabled
            ? (progressEvent) => {
                pushFrame({
                  event: "state_transition",
                  data: progressEvent,
                });
              }
            : undefined,
        });

        pushFrame({
          event: "cloudevent",
          data: executionResult.cloudEvent,
        });

        if (executionResult.errorEnvelope !== undefined) {
          pushFrame({
            event: "error",
            data: executionResult.errorEnvelope,
          });
        }

        pushFrame({
          event: "done",
          data: {
            correlationId: executionResult.correlationId,
            httpStatus: executionResult.httpStatus,
            status: executionResult.state.status,
            replayed: executionResult.replayed,
          },
        });
      } catch (err: unknown) {
        const fallbackCorrelationId = input.correlationId?.trim() || randomUUID();
        const envelope = this.toErrorEnvelope(err, fallbackCorrelationId);
        pushFrame({
          event: "error",
          data: envelope,
        });
        pushFrame({
          event: "done",
          data: {
            correlationId: fallbackCorrelationId,
            httpStatus: envelope.httpStatus ?? 500,
            status: "REJECTED",
            replayed: false,
          },
        });
      } finally {
        streamState.finished = true;
        if (notifyNext !== null) {
          const wake = notifyNext;
          notifyNext = null;
          wake();
        }
      }
    };

    const backgroundPromise = run();

    while (!streamState.finished || queue.length > 0) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          notifyNext = resolve;
        });
      }
      while (queue.length > 0) {
        const nextFrame = queue.shift();
        if (nextFrame !== undefined) {
          yield nextFrame;
        }
      }
    }

    await backgroundPromise;
  }

  public getObservabilitySnapshot(): F01ObservabilitySnapshot {
    return {
      contractId: OWN19_CONTRACT_ID,
      milestone: OWN19_FROZEN_MILESTONE,
      owner: OWN19_OWNER,
      featureFlags: this.featureFlags,
      otelRingBuffer: {
        capacity: this.spanBuffer.capacity(),
        size: this.spanBuffer.size(),
        droppedCount: this.spanBuffer.droppedCount(),
        spans: this.spanBuffer.snapshot(),
      },
    };
  }

  // ==========================================================================
  // Internal State Machine & Helpers
  // ==========================================================================

  private extractOpenMlsMetadata(operation: SharedRebacOperation): OpenMlsRoomMetadata | undefined {
    switch (operation.operation) {
      case "check_permission":
      case "write_relationships":
        return operation.openMls;
      case "validate_e2ee_room":
        return operation.room;
      case "compile_policy_dag":
      case "health_probe":
      default:
        return undefined;
    }
  }

  private verifyCheckpoint(record: FmgmakeCoreF01StateRecord | null, tenantId: string) {
    if (!record || record.tenant_id !== tenantId) return null;
    let payload: unknown;
    try {
      payload = JSON.parse(record.payload_json);
    } catch {
      throw new IdempotencyConflictError("Checkpoint data is invalid");
    }
    if (
      !isStoredPayloadEnvelope(payload) ||
      record.audit_checksum !==
        computeAuditChecksum({
          tenantId,
          idempotencyKey: record.idempotency_key,
          status: record.status,
          payloadJson: record.payload_json,
          previousChecksum: payload.previousChecksum,
        })
    ) {
      throw new IdempotencyConflictError("Checkpoint integrity check failed");
    }
    return record;
  }

  private replayFromStoredRecord(
    stored: FmgmakeCoreF01StateRecord,
    requestDigest: string,
    correlationId: string
  ): F01ExecutionResult {
    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(stored.payload_json);
    } catch {
      throw new IdempotencyConflictError(
        `Stored state for idempotency key "${stored.idempotency_key}" is corrupted`,
        {
          tenantId: stored.tenant_id,
          idempotencyKey: stored.idempotency_key,
          correlationId,
        }
      );
    }

    if (!isStoredPayloadEnvelope(parsedRaw)) {
      throw new IdempotencyConflictError(
        `Stored state for idempotency key "${stored.idempotency_key}" does not match StoredPayloadEnvelope schema`,
        {
          tenantId: stored.tenant_id,
          idempotencyKey: stored.idempotency_key,
          correlationId,
        }
      );
    }

    const parsedEnvelope = parsedRaw;

    if (parsedEnvelope.requestDigest !== requestDigest) {
      throw new IdempotencyConflictError(
        `Idempotency key "${stored.idempotency_key}" was previously executed with a different request payload`,
        {
          tenantId: stored.tenant_id,
          idempotencyKey: stored.idempotency_key,
          correlationId,
        }
      );
    }

    const cloudEvent: Own19CloudEvent =
      parsedEnvelope.cloudEvent !== undefined
        ? {
            ...parsedEnvelope.cloudEvent,
            auditchecksum: stored.audit_checksum,
          }
        : this.buildCloudEvent({
            record: stored,
            operation: parsedEnvelope.operation,
            correlationId: parsedEnvelope.correlationId || correlationId,
            degradedFallbackUsed: parsedEnvelope.degradedFallbackUsed,
            result: parsedEnvelope.result,
            errorEnvelope: parsedEnvelope.errorEnvelope,
          });

    return {
      httpStatus: parsedEnvelope.httpStatus,
      state: stored,
      result: parsedEnvelope.result,
      cloudEvent,
      replayed: true,
      degradedFallbackUsed: parsedEnvelope.degradedFallbackUsed,
      correlationId: parsedEnvelope.correlationId || correlationId,
      errorEnvelope: parsedEnvelope.errorEnvelope,
    };
  }

  private async runStateMachine(params: {
    readonly authenticatedTenantId: string;
    readonly idempotencyKey: string;
    readonly operation: SharedRebacOperation;
    readonly requestDigest: string;
    readonly correlationId: string;
    readonly onProgress?: (event: F01ProgressEvent) => void;
  }): Promise<F01ExecutionResult> {
    const { authenticatedTenantId, idempotencyKey, operation, requestDigest, correlationId, onProgress } =
      params;

    const traceId = sha256Hex(correlationId).slice(0, 32);
    const recordId = `f01_${sha256Hex(
      canonicalizeJson({
        tenantId: authenticatedTenantId,
        idempotencyKey,
      })
    ).slice(0, 24)}`;

    let currentStatus: FmgmakeCoreF01Status | null = null;
    let previousChecksum: string | undefined;
    let latestRecord: FmgmakeCoreF01StateRecord | null = null;

    const checkpoint = async (
      nextStatus: FmgmakeCoreF01Status,
      envelope: StoredPayloadEnvelope,
      spanStartMs: number
    ): Promise<FmgmakeCoreF01StateRecord> => {
      if (currentStatus !== null) {
        assertValidTransition(currentStatus, nextStatus);
      }

      const payloadJson = canonicalizeJson({ ...envelope, previousChecksum });
      const auditChecksum = computeAuditChecksum({
        tenantId: authenticatedTenantId,
        idempotencyKey,
        status: nextStatus,
        payloadJson,
        previousChecksum,
      });

      const record: FmgmakeCoreF01StateRecord = {
        id: recordId,
        tenant_id: authenticatedTenantId,
        idempotency_key: idempotencyKey,
        status: nextStatus,
        payload_json: payloadJson,
        audit_checksum: auditChecksum,
      };

      const persisted = await this.store.upsert(record, previousChecksum);
      currentStatus = nextStatus;
      previousChecksum = persisted.audit_checksum;
      latestRecord = persisted;

      const timestamp = new Date().toISOString();
      const durationMs = Math.max(0, Number((performance.now() - spanStartMs).toFixed(3)));

      this.spanBuffer.record({
        traceId,
        spanId: sha256Hex(`${traceId}:${nextStatus}:${timestamp}`).slice(0, 16),
        name: `f01.${operation.operation}.${nextStatus.toLowerCase()}`,
        tenantId: authenticatedTenantId,
        correlationId,
        status: nextStatus === "FAILED" ? "ERROR" : nextStatus === "DEGRADED_COMPLETED" ? "DEGRADED" : "OK",
        startTimeIso: timestamp,
        durationMs,
        attributes: {
          "f01.operation": operation.operation,
          "f01.status": nextStatus,
          "f01.record_id": persisted.id,
          "f01.degraded_fallback": envelope.degradedFallbackUsed,
        },
      });

      onProgress?.({
        event: "state_transition",
        status: persisted.status,
        recordId: persisted.id,
        tenantId: persisted.tenant_id,
        idempotencyKey: persisted.idempotency_key,
        auditChecksum: persisted.audit_checksum,
        correlationId,
        timestamp,
      });

      return persisted;
    };

    const overallStart = performance.now();

    // PENDING
    await checkpoint(
      "PENDING",
      {
        requestDigest,
        operation: operation.operation,
        httpStatus: 202,
        degradedFallbackUsed: false,
        correlationId,
        result: null,
      },
      overallStart
    );

    try {
      // VALIDATED
      const validateStart = performance.now();
      const attachedOpenMls = this.extractOpenMlsMetadata(operation);
      if (attachedOpenMls !== undefined && this.featureFlags.openMlsStrictNoDowngrade) {
        const roomKey = `${authenticatedTenantId}\u0000${attachedOpenMls.roomId}`;
        const existingRoom = this.knownOpenMlsRooms.get(roomKey);
        validateOpenMlsNoDowngrade(attachedOpenMls, existingRoom);
        await this.store.advanceRoom?.(attachedOpenMls);
      }

      await checkpoint(
        "VALIDATED",
        {
          requestDigest,
          operation: operation.operation,
          httpStatus: 202,
          degradedFallbackUsed: false,
          correlationId,
          result: null,
        },
        validateStart
      );

      // COMPILED
      const compileStart = performance.now();
      let compiledDag: CompiledPolicyDag | undefined;
      if (operation.operation === "compile_policy_dag") {
        compiledDag = validateAndCompilePolicyDag(operation.dag);
      }

      await checkpoint(
        "COMPILED",
        {
          requestDigest,
          operation: operation.operation,
          httpStatus: 202,
          degradedFallbackUsed: false,
          correlationId,
          result: compiledDag ?? null,
        },
        compileStart
      );

      // EXECUTING
      const execStart = performance.now();
      await checkpoint(
        "EXECUTING",
        {
          requestDigest,
          operation: operation.operation,
          httpStatus: 202,
          degradedFallbackUsed: false,
          correlationId,
          result: compiledDag ?? null,
        },
        execStart
      );

      let outcome: F01OperationOutcome = null;
      let degradedFallbackUsed = false;
      let httpStatus = 200;

      switch (operation.operation) {
        case "check_permission": {
          const checkPayload: Own19PermissionCheckPayload = {
            resource: operation.resource,
            permission: operation.permission,
            subject: {
              objectType: operation.subject.object.objectType,
              objectId: operation.subject.object.objectId,
              ...(operation.subject.optionalRelation !== undefined
                ? { relation: operation.subject.optionalRelation }
                : {}),
            },
            consistency: operation.consistency,
            zedToken: operation.zedToken,
          };
          const checkResult = await this.adapter.checkPermission({
            tenantId: authenticatedTenantId,
            check: checkPayload,
            correlationId,
          });
          outcome = checkResult;
          degradedFallbackUsed = checkResult.degradedFallbackUsed;
          if (operation.openMls !== undefined) {
            this.rememberOpenMlsRoom(authenticatedTenantId, operation.openMls);
          }
          break;
        }

        case "write_relationships": {
          const normalizedUpdates = operation.updates.map((u) => ({
            operation: u.operation === "delete" ? ("delete" as const) : ("touch" as const),
            relationship: {
              resource: u.resource,
              relation: u.relation,
              subject: {
                objectType: u.subject.object.objectType,
                objectId: u.subject.object.objectId,
                ...(u.subject.optionalRelation !== undefined ? { relation: u.subject.optionalRelation } : {}),
              },
            },
          }));
          const writeResult = await this.adapter.writeRelationships({
            tenantId: authenticatedTenantId,
            updates: normalizedUpdates,
            correlationId,
          });
          outcome = writeResult;
          degradedFallbackUsed = false;
          if (operation.openMls !== undefined) {
            this.rememberOpenMlsRoom(authenticatedTenantId, operation.openMls);
          }
          break;
        }

        case "compile_policy_dag": {
          outcome = compiledDag ?? validateAndCompilePolicyDag(operation.dag);
          degradedFallbackUsed = false;
          break;
        }

        case "validate_e2ee_room": {
          const roomResult = await this.adapter.validateE2eeRoom({
            tenantId: authenticatedTenantId,
            room: operation.room,
            correlationId,
          });
          outcome = roomResult;
          degradedFallbackUsed = false;
          this.rememberOpenMlsRoom(authenticatedTenantId, operation.room);
          break;
        }

        case "health_probe": {
          const probeResult = await this.adapter.probeHealth(correlationId);
          outcome = probeResult;
          degradedFallbackUsed = probeResult.degradedFallbackUsed;
          httpStatus = probeResult.healthy ? 200 : 503;
          break;
        }
      }

      const terminalStatus: FmgmakeCoreF01Status = degradedFallbackUsed ? "DEGRADED_COMPLETED" : "COMPLETED";

      const provisionalEnvelope: StoredPayloadEnvelope = {
        requestDigest,
        operation: operation.operation,
        httpStatus,
        degradedFallbackUsed,
        correlationId,
        result: outcome,
      };

      const provisionalPayloadJson = canonicalizeJson(provisionalEnvelope);
      const provisionalChecksum = computeAuditChecksum({
        tenantId: authenticatedTenantId,
        idempotencyKey,
        status: terminalStatus,
        payloadJson: provisionalPayloadJson,
        previousChecksum,
      });

      const cloudEvent = this.buildCloudEvent({
        record: {
          id: recordId,
          tenant_id: authenticatedTenantId,
          idempotency_key: idempotencyKey,
          status: terminalStatus,
          payload_json: provisionalPayloadJson,
          audit_checksum: provisionalChecksum,
        },
        operation: operation.operation,
        correlationId,
        degradedFallbackUsed,
        result: outcome,
      });

      const finalRecord = await checkpoint(
        terminalStatus,
        {
          ...provisionalEnvelope,
          cloudEvent,
        },
        execStart
      );

      const finalCloudEvent: Own19CloudEvent = {
        ...cloudEvent,
        auditchecksum: finalRecord.audit_checksum,
      };

      return {
        httpStatus,
        state: finalRecord,
        result: outcome,
        cloudEvent: finalCloudEvent,
        replayed: false,
        degradedFallbackUsed,
        correlationId,
      };
    } catch (err: unknown) {
      const errorStart = performance.now();
      const errorEnvelope = this.toErrorEnvelope(err, correlationId);

      const failedEnvelope: StoredPayloadEnvelope = {
        requestDigest,
        operation: operation.operation,
        httpStatus: errorEnvelope.httpStatus ?? 500,
        degradedFallbackUsed: false,
        correlationId,
        result: null,
        errorEnvelope,
      };

      const provisionalFailedPayload = canonicalizeJson(failedEnvelope);
      const provisionalFailedChecksum = computeAuditChecksum({
        tenantId: authenticatedTenantId,
        idempotencyKey,
        status: "FAILED",
        payloadJson: provisionalFailedPayload,
        previousChecksum,
      });

      const failedCloudEvent = this.buildCloudEvent({
        record: {
          id: recordId,
          tenant_id: authenticatedTenantId,
          idempotency_key: idempotencyKey,
          status: "FAILED",
          payload_json: provisionalFailedPayload,
          audit_checksum: provisionalFailedChecksum,
        },
        operation: operation.operation,
        correlationId,
        degradedFallbackUsed: false,
        result: null,
        errorEnvelope,
      });

      const currentRecord = latestRecord as FmgmakeCoreF01StateRecord | null;
      const failedRecord =
        currentRecord !== null && F01_STATE_TRANSITIONS[currentRecord.status].includes("FAILED")
          ? await checkpoint(
              "FAILED",
              {
                ...failedEnvelope,
                cloudEvent: failedCloudEvent,
              },
              errorStart
            )
          : (currentRecord ?? {
              id: recordId,
              tenant_id: authenticatedTenantId,
              idempotency_key: idempotencyKey,
              status: "FAILED" as const,
              payload_json: provisionalFailedPayload,
              audit_checksum: provisionalFailedChecksum,
            });

      return {
        httpStatus: errorEnvelope.httpStatus ?? 500,
        state: failedRecord,
        result: null,
        cloudEvent: {
          ...failedCloudEvent,
          auditchecksum: failedRecord.audit_checksum,
        },
        replayed: false,
        degradedFallbackUsed: false,
        correlationId,
        errorEnvelope,
      };
    }
  }

  private rememberOpenMlsRoom(tenantId: string, room: OpenMlsRoomMetadata): void {
    const key = `${tenantId}\u0000${room.roomId}`;
    this.knownOpenMlsRooms.set(key, { ...room });
  }

  private buildCloudEvent(params: {
    readonly record: FmgmakeCoreF01StateRecord;
    readonly operation: SharedRebacOperation["operation"];
    readonly correlationId: string;
    readonly degradedFallbackUsed: boolean;
    readonly result: F01OperationOutcome;
    readonly errorEnvelope?: Ses2ErrorEnvelope;
  }): Own19CloudEvent {
    return {
      specversion: OWN19_CLOUDEVENT_SPECVERSION,
      id: `evt_${sha256Hex(`${params.record.id}:${params.record.status}:${params.correlationId}`).slice(0, 24)}`,
      source: `urn:meridian:${OWN19_OWNER}:${OWN19_CONTRACT_ID}`,
      type: OWN19_CLOUDEVENT_TYPE,
      datacontenttype: "application/json",
      time: new Date().toISOString(),
      subject: `${params.record.tenant_id}/${params.operation}/${params.record.id}`,
      tenantid: params.record.tenant_id,
      correlationid: params.correlationId,
      auditchecksum: params.record.audit_checksum,
      data: {
        contractId: OWN19_CONTRACT_ID,
        milestone: OWN19_FROZEN_MILESTONE,
        operation: params.operation,
        recordId: params.record.id,
        idempotencyKey: params.record.idempotency_key,
        status: params.record.status,
        degradedFallbackUsed: params.degradedFallbackUsed,
        result: params.result,
        ...(params.errorEnvelope !== undefined ? { error: params.errorEnvelope } : {}),
      },
    };
  }

  private toErrorEnvelope(err: unknown, correlationId: string): Ses2ErrorEnvelope {
    const timestamp = new Date().toISOString();

    if (
      err instanceof TenantIsolationError ||
      err instanceof IdempotencyConflictError ||
      err instanceof SchemaValidationError ||
      err instanceof StateTransitionError ||
      err instanceof DagValidationError ||
      err instanceof OpenMlsDowngradeError
    ) {
      return {
        code: err.code,
        message: err.message,
        httpStatus: err.httpStatus,
        correlation_id: correlationId,
        degraded_fallback_used: false,
        retryable: false,
        timestamp,
        details: err.details !== undefined ? { ...err.details } : undefined,
      };
    }

    if (err instanceof Error) {
      let retryable = true;
      let degradedFallbackUsed = false;
      if ("envelope" in err && typeof err.envelope === "object" && err.envelope !== null) {
        const envObj = err.envelope;
        if ("retryable" in envObj && typeof envObj.retryable === "boolean") {
          retryable = envObj.retryable;
        }
        if ("degraded_fallback_used" in envObj && typeof envObj.degraded_fallback_used === "boolean") {
          degradedFallbackUsed = envObj.degraded_fallback_used;
        }
      }
      return {
        code: OWN19_PROVIDER_UNAVAILABLE_CODE,
        message: "Authzed/SpiceDB ReBAC provider unavailable",
        httpStatus: 503,
        correlation_id: correlationId,
        degraded_fallback_used: degradedFallbackUsed,
        retryable,
        timestamp,
        details: { errorName: err.name },
      };
    }

    return {
      code: OWN19_PROVIDER_UNAVAILABLE_CODE,
      message: "Unexpected error executing Shared Authzed/SpiceDB ReBAC operation",
      httpStatus: 503,
      correlation_id: correlationId,
      degraded_fallback_used: false,
      retryable: true,
      timestamp,
    };
  }
}

export function createSharedAuthzedRebacService(
  config: SharedAuthzedRebacServiceConfig
): SharedAuthzedRebacService {
  return new SharedAuthzedRebacService(config);
}
