import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  type AdapterHealthOutcome,
  type InAppMicroSurveyAdapter,
  type MicroResponseSubmissionOutcome,
  type TriggerEvaluationOutcome,
} from "./in_app_behavioral_micro_surveys_adapter";
import {
  type F02CloudEvent,
  F02CloudEventSchema,
  F02_CLOUDEVENT_SPECVERSION,
  F02_CLOUDEVENT_TYPE,
  F02_FEATURE_ID,
  type FmgmakeCoreF02StateRecord,
  type FmgmakeCoreF02Status,
  type InAppMicroSurveyOperation,
  type InAppMicroSurveyRequest,
  InAppMicroSurveyRequestSchema,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  type OpenMlsRoomMetadata,
  type OpenMlsValidationResult,
  SES3_OTEL_RING_BUFFER_CAPACITY,
  type Ses2ErrorEnvelope,
  Ses2ErrorEnvelopeSchema,
  type StreamTransformChunk,
  canonicalizeJson,
  computeAuditChecksum,
  sha256Hex,
  validateOpenMlsNoDowngrade,
} from "./in_app_behavioral_micro_surveys_schema";

// ============================================================================
// Domain Errors
// ============================================================================

export class TenantIsolationError extends Error {
  public readonly code = "F02_TENANT_ISOLATION_VIOLATION" as const;
  public readonly httpStatus = 403 as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "TenantIsolationError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class IdempotencyConflictError extends Error {
  public readonly code = "F02_IDEMPOTENCY_CONFLICT" as const;
  public readonly httpStatus = 409 as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "IdempotencyConflictError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class SchemaValidationError extends Error {
  public readonly code = "F02_SCHEMA_VALIDATION_ERROR" as const;
  public readonly httpStatus = 400 as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "SchemaValidationError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ChecksumMismatchError extends Error {
  public readonly code = "F02_STREAM_CHECKSUM_MISMATCH" as const;
  public readonly httpStatus = 422 as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "ChecksumMismatchError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ============================================================================
// [SES-3] Non-Blocking OTel Span Ring Buffer (1000-event cap) & Static Flags
// ============================================================================

export interface OtelSpanRecord {
  readonly spanId: string;
  readonly traceId: string;
  readonly name: string;
  readonly tenantId: string;
  readonly status: "OK" | "ERROR";
  readonly durationMs: number;
  readonly timestamp: string;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}

export class OtelSpanRingBuffer {
  private readonly buffer: (OtelSpanRecord | undefined)[];
  private readonly cap: number;
  private head = 0;
  private count = 0;
  private dropped = 0;

  public constructor(capacity: number = SES3_OTEL_RING_BUFFER_CAPACITY) {
    this.cap = Math.max(1, capacity);
    this.buffer = Array.from({ length: this.cap });
  }

  public record(span: OtelSpanRecord): void {
    const writeIndex = (this.head + this.count) % this.cap;
    if (this.count === this.cap) {
      this.buffer[this.head] = span;
      this.head = (this.head + 1) % this.cap;
      this.dropped += 1;
    } else {
      this.buffer[writeIndex] = span;
      this.count += 1;
    }
  }

  public capacity(): number {
    return this.cap;
  }

  public size(): number {
    return this.count;
  }

  public droppedCount(): number {
    return this.dropped;
  }

  public snapshot(): OtelSpanRecord[] {
    const items: OtelSpanRecord[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.head + i) % this.cap;
      const item = this.buffer[idx];
      if (item !== undefined) {
        items.push(item);
      }
    }
    return items;
  }
}

export interface F02FeatureFlags {
  readonly zeroCopyStreamingEnabled: boolean;
  readonly adaptiveBackpressureEnabled: boolean;
  readonly deterministicResultCacheEnabled: boolean;
  readonly localBehavioralFallbackEnabled: boolean;
  readonly openMlsNoDowngradeEnforced: boolean;
  readonly otelRingBufferCapacity: number;
}

export const DEFAULT_F02_FEATURE_FLAGS: Readonly<F02FeatureFlags> = Object.freeze({
  zeroCopyStreamingEnabled: true,
  adaptiveBackpressureEnabled: true,
  deterministicResultCacheEnabled: true,
  localBehavioralFallbackEnabled: true,
  openMlsNoDowngradeEnforced: true,
  otelRingBufferCapacity: SES3_OTEL_RING_BUFFER_CAPACITY,
});

// ============================================================================
// Core Algorithm: Zero-Copy Streaming Pipeline with Adaptive Backpressure
// ============================================================================

export interface ZeroCopyFrameResult {
  readonly sequence: number;
  readonly byteLength: number;
  readonly sliceCount: number;
  readonly sha256: string;
}

export interface StreamBatchTransformOutcome {
  readonly batchId: string;
  readonly totalChunks: number;
  readonly totalBytes: number;
  readonly totalZeroCopySlices: number;
  readonly peakInFlightCredits: number;
  readonly backpressurePauses: number;
  readonly batchChecksumSha256: string;
  readonly frames: readonly ZeroCopyFrameResult[];
}

export interface StreamProgressCallback {
  (progress: {
    readonly sequence: number;
    readonly processedChunks: number;
    readonly totalChunks: number;
    readonly availableCredits: number;
    readonly frameSha256: string;
  }): void;
}

const textEncoder = new TextEncoder();

function decodeChunkToBytes(chunk: StreamTransformChunk): Uint8Array {
  if (chunk.encoding === "base64") {
    return Uint8Array.from(Buffer.from(chunk.payload, "base64"));
  }
  return textEncoder.encode(chunk.payload);
}

/**
 * Zero-copy streaming pipeline using Uint8Array.prototype.subarray (no intermediate
 * full-buffer allocation) with adaptive credit-based backpressure and deterministic
 * per-frame + batch SHA-256 verification.
 */
export async function runZeroCopyBackpressurePipeline(params: {
  readonly batchId: string;
  readonly chunks: readonly StreamTransformChunk[];
  readonly highWaterMark: number;
  readonly workerConcurrency: number;
  readonly sliceSizeBytes: number;
  readonly onProgress?: StreamProgressCallback;
}): Promise<StreamBatchTransformOutcome> {
  // Sort deterministically by sequence
  const orderedChunks = [...params.chunks].toSorted((a, b) => a.sequence - b.sequence);
  const maxCredits = Math.max(1, Math.min(params.highWaterMark, params.workerConcurrency * 4));
  const flow = {
    availableCredits: maxCredits,
    inFlight: 0,
    peakInFlightCredits: 0,
    backpressurePauses: 0,
    totalBytes: 0,
    totalZeroCopySlices: 0,
  };

  const results: ZeroCopyFrameResult[] = [];
  const waiters: (() => void)[] = [];

  const acquireCredit = async (): Promise<void> => {
    while (flow.availableCredits <= 0 || flow.inFlight >= params.workerConcurrency) {
      flow.backpressurePauses += 1;
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    }
    flow.availableCredits -= 1;
    flow.inFlight += 1;
    const usedCredits = maxCredits - flow.availableCredits;
    if (usedCredits > flow.peakInFlightCredits) {
      flow.peakInFlightCredits = usedCredits;
    }
  };

  const releaseCredit = (): void => {
    flow.inFlight -= 1;
    flow.availableCredits = Math.min(maxCredits, flow.availableCredits + 1);
    const next = waiters.shift();
    if (next !== undefined) {
      next();
    }
  };

  const processOne = async (chunk: StreamTransformChunk, index: number): Promise<void> => {
    await acquireCredit();
    try {
      const rawBytes = decodeChunkToBytes(chunk);
      const byteLength = rawBytes.byteLength;
      const hash = sha256Hex(rawBytes);

      if (chunk.expectedSha256 !== undefined && chunk.expectedSha256.toLowerCase() !== hash.toLowerCase()) {
        throw new ChecksumMismatchError(`Chunk sequence ${chunk.sequence} failed SHA-256 verification`, {
          sequence: chunk.sequence,
          expected: chunk.expectedSha256,
          actual: hash,
        });
      }

      // Zero-copy slicing via subarray() — shares underlying ArrayBuffer without copying
      let sliceCount = 0;
      for (let offset = 0; offset < byteLength; offset += params.sliceSizeBytes) {
        const view = rawBytes.subarray(offset, Math.min(byteLength, offset + params.sliceSizeBytes));
        if (view.byteLength > 0) {
          sliceCount += 1;
        }
      }

      flow.totalBytes += byteLength;
      flow.totalZeroCopySlices += sliceCount;

      results[index] = {
        sequence: chunk.sequence,
        byteLength,
        sliceCount,
        sha256: hash,
      };

      params.onProgress?.({
        sequence: chunk.sequence,
        processedChunks: results.filter((r) => r !== undefined).length,
        totalChunks: orderedChunks.length,
        availableCredits: flow.availableCredits,
        frameSha256: hash,
      });
    } finally {
      releaseCredit();
    }
  };

  await Promise.all(orderedChunks.map((chunk, idx) => processOne(chunk, idx)));

  const batchChecksumSha256 = sha256Hex(
    canonicalizeJson({
      batchId: params.batchId,
      frames: results.map((f) => ({ sequence: f.sequence, byteLength: f.byteLength, sha256: f.sha256 })),
    })
  );

  return {
    batchId: params.batchId,
    totalChunks: orderedChunks.length,
    totalBytes: flow.totalBytes,
    totalZeroCopySlices: flow.totalZeroCopySlices,
    peakInFlightCredits: flow.peakInFlightCredits,
    backpressurePauses: flow.backpressurePauses,
    batchChecksumSha256,
    frames: results,
  };
}

// ============================================================================
// Pluggable State Store: fmgmake_core_f02_state_f02
// ============================================================================

export interface F02StateStore {
  getById(tenantId: string, id: string): Promise<FmgmakeCoreF02StateRecord | null>;
  getByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<FmgmakeCoreF02StateRecord | null>;
  upsert(record: FmgmakeCoreF02StateRecord): Promise<void>;
  listByTenant(tenantId: string): Promise<readonly FmgmakeCoreF02StateRecord[]>;
}

export class InMemoryF02StateStore implements F02StateStore {
  private readonly byId = new Map<string, FmgmakeCoreF02StateRecord>();
  private readonly byTenantAndKey = new Map<string, FmgmakeCoreF02StateRecord>();
  private readonly maxRecords: number;

  public constructor(maxRecords = 10_000) {
    this.maxRecords = Math.max(100, maxRecords);
  }

  public async getById(tenantId: string, id: string): Promise<FmgmakeCoreF02StateRecord | null> {
    const record = this.byId.get(id);
    if (record === undefined) {
      return null;
    }
    if (record.tenant_id !== tenantId) {
      throw new TenantIsolationError(
        "Cross-tenant access to fmgmake_core_f02_state_f02 record is forbidden",
        {
          requestedTenantId: tenantId,
          recordId: id,
        }
      );
    }
    return { ...record };
  }

  public async getByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<FmgmakeCoreF02StateRecord | null> {
    const record = this.byTenantAndKey.get(`${tenantId}\u0000${idempotencyKey}`);
    return record !== undefined ? { ...record } : null;
  }

  public async upsert(record: FmgmakeCoreF02StateRecord): Promise<void> {
    const compositeKey = `${record.tenant_id}\u0000${record.idempotency_key}`;
    if (!this.byId.has(record.id) && this.byId.size >= this.maxRecords) {
      const oldestId = this.byId.keys().next().value;
      if (oldestId !== undefined) {
        const oldest = this.byId.get(oldestId);
        this.byId.delete(oldestId);
        if (oldest !== undefined) {
          this.byTenantAndKey.delete(`${oldest.tenant_id}\u0000${oldest.idempotency_key}`);
        }
      }
    }
    const copy = { ...record };
    this.byId.set(record.id, copy);
    this.byTenantAndKey.set(compositeKey, copy);
  }

  public async listByTenant(tenantId: string): Promise<readonly FmgmakeCoreF02StateRecord[]> {
    const out: FmgmakeCoreF02StateRecord[] = [];
    for (const record of this.byId.values()) {
      if (record.tenant_id === tenantId) {
        out.push({ ...record });
      }
    }
    return out;
  }
}

// ============================================================================
// Service Execution Types & gRPC Bidi-Stream Frame Protocol
// ============================================================================

export type F02OperationOutcome =
  | TriggerEvaluationOutcome
  | StreamBatchTransformOutcome
  | MicroResponseSubmissionOutcome
  | OpenMlsValidationResult
  | AdapterHealthOutcome
  | null;

export interface F02ExecutionResult {
  readonly httpStatus: number;
  readonly state: FmgmakeCoreF02StateRecord;
  readonly result: F02OperationOutcome;
  readonly cloudEvent: F02CloudEvent;
  readonly replayed: boolean;
  readonly degradedFallbackUsed: boolean;
  readonly correlationId: string;
  readonly errorEnvelope?: Ses2ErrorEnvelope;
}

export interface F02BidiStreamFrame {
  readonly event: "ack" | "state_transition" | "progress" | "cloudevent" | "error" | "done";
  readonly data: unknown;
}

interface StoredPayloadEnvelope {
  readonly requestDigest: string;
  readonly operation: InAppMicroSurveyOperation["operation"];
  readonly httpStatus: number;
  readonly degradedFallbackUsed: boolean;
  readonly correlationId: string;
  readonly result: F02OperationOutcome;
  readonly cloudEvent?: F02CloudEvent;
  readonly errorEnvelope?: Ses2ErrorEnvelope;
}

export interface InAppMicroSurveyServiceConfig {
  readonly adapter: InAppMicroSurveyAdapter;
  readonly store?: F02StateStore;
  readonly spanBuffer?: OtelSpanRingBuffer;
  readonly featureFlags?: Partial<F02FeatureFlags>;
}

const VALID_TRANSITIONS: Readonly<Record<FmgmakeCoreF02Status, readonly FmgmakeCoreF02Status[]>> =
  Object.freeze({
    PENDING: ["VALIDATED", "FAILED"],
    VALIDATED: ["STREAMING", "EXECUTING", "FAILED"],
    STREAMING: ["EXECUTING", "COMPLETED", "DEGRADED_COMPLETED", "FAILED"],
    EXECUTING: ["COMPLETED", "DEGRADED_COMPLETED", "FAILED"],
    COMPLETED: [],
    DEGRADED_COMPLETED: [],
    FAILED: [],
  });

// ============================================================================
// InAppBehavioralMicroSurveysService
// ============================================================================

export class InAppBehavioralMicroSurveysService {
  private readonly adapter: InAppMicroSurveyAdapter;
  private readonly store: F02StateStore;
  private readonly spanBuffer: OtelSpanRingBuffer;
  private readonly featureFlags: Readonly<F02FeatureFlags>;
  private readonly inFlight = new Map<
    string,
    { readonly requestDigest: string; readonly promise: Promise<F02ExecutionResult> }
  >();
  private readonly knownOpenMlsRooms = new Map<string, OpenMlsRoomMetadata>();

  public constructor(config: InAppMicroSurveyServiceConfig) {
    this.adapter = config.adapter;
    this.store = config.store ?? new InMemoryF02StateStore();
    this.spanBuffer = config.spanBuffer ?? new OtelSpanRingBuffer(SES3_OTEL_RING_BUFFER_CAPACITY);
    this.featureFlags = Object.freeze({
      ...DEFAULT_F02_FEATURE_FLAGS,
      ...config.featureFlags,
    });
  }

  public getFeatureFlags(): Readonly<F02FeatureFlags> {
    return this.featureFlags;
  }

  public getObservabilitySnapshot(): {
    readonly featureId: typeof F02_FEATURE_ID;
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly featureFlags: Readonly<F02FeatureFlags>;
    readonly otelRingBuffer: {
      readonly capacity: number;
      readonly size: number;
      readonly droppedCount: number;
      readonly spans: readonly OtelSpanRecord[];
    };
  } {
    return {
      featureId: F02_FEATURE_ID,
      contractId: OWN19_CONTRACT_ID,
      featureFlags: this.featureFlags,
      otelRingBuffer: {
        capacity: this.spanBuffer.capacity(),
        size: this.spanBuffer.size(),
        droppedCount: this.spanBuffer.droppedCount(),
        spans: this.spanBuffer.snapshot(),
      },
    };
  }

  public async getStateById(tenantId: string, id: string): Promise<FmgmakeCoreF02StateRecord | null> {
    return this.store.getById(tenantId, id);
  }

  public async getStateByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<FmgmakeCoreF02StateRecord | null> {
    return this.store.getByTenantAndIdempotencyKey(tenantId, idempotencyKey);
  }

  public async execute(params: {
    readonly authenticatedTenantId: string;
    readonly idempotencyKey: string;
    readonly rawBody: unknown;
    readonly correlationId?: string;
    readonly onFrame?: (frame: F02BidiStreamFrame) => void;
  }): Promise<F02ExecutionResult> {
    const startMs = performance.now();
    const trimmedKey = params.idempotencyKey.trim();
    if (trimmedKey.length === 0 || trimmedKey.length > 256) {
      throw new SchemaValidationError("Idempotency-Key must be between 1 and 256 characters");
    }

    const parsed = InAppMicroSurveyRequestSchema.safeParse(params.rawBody);
    if (!parsed.success) {
      throw new SchemaValidationError("Request payload failed v1 schema validation", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }

    const request: InAppMicroSurveyRequest = parsed.data;
    const correlationId =
      params.correlationId ??
      request.correlation_id ??
      `corr_${sha256Hex(`${request.tenant_id}:${trimmedKey}`).slice(0, 16)}`;

    if (request.tenant_id !== params.authenticatedTenantId) {
      throw new TenantIsolationError("Authenticated tenant does not match request tenant_id", {
        authenticatedTenantId: params.authenticatedTenantId,
        requestTenantId: request.tenant_id,
      });
    }

    const openMlsRoom = this.extractOpenMlsRoom(request.payload);
    if (openMlsRoom !== undefined && openMlsRoom.tenantId !== params.authenticatedTenantId) {
      throw new TenantIsolationError("OpenMLS room tenantId does not match authenticated tenant", {
        authenticatedTenantId: params.authenticatedTenantId,
        roomTenantId: openMlsRoom.tenantId,
      });
    }

    const requestDigest = sha256Hex(
      canonicalizeJson({
        schemaVersion: request.schemaVersion,
        tenant_id: request.tenant_id,
        payload: request.payload,
      })
    );
    const compositeKey = `${params.authenticatedTenantId}\u0000${trimmedKey}`;

    // Synchronous inFlight check BEFORE any await to prevent TOCTOU race conditions
    const active = this.inFlight.get(compositeKey);
    if (active !== undefined) {
      if (active.requestDigest !== requestDigest) {
        throw new IdempotencyConflictError("Idempotency-Key already in flight with a different payload", {
          idempotencyKey: trimmedKey,
        });
      }
      const inFlightResult = await active.promise;
      return { ...inFlightResult, replayed: true };
    }

    let resolveOuter!: (res: F02ExecutionResult) => void;
    let rejectOuter!: (err: unknown) => void;
    const sharedPromise = new Promise<F02ExecutionResult>((resolve, reject) => {
      resolveOuter = resolve;
      rejectOuter = reject;
    });

    sharedPromise.catch(() => undefined);
    this.inFlight.set(compositeKey, { requestDigest, promise: sharedPromise });

    try {
      const existing = await this.store.getByTenantAndIdempotencyKey(
        params.authenticatedTenantId,
        trimmedKey
      );
      if (existing !== null) {
        const replayed = this.replayStoredRecord(existing, requestDigest, correlationId);
        this.recordSpan(
          "f02.execute.replay",
          params.authenticatedTenantId,
          "OK",
          performance.now() - startMs,
          {
            operation: request.payload.operation,
            replayed: true,
          }
        );
        resolveOuter(replayed);
        return replayed;
      }

      const fresh = await this.runStateMachine({
        authenticatedTenantId: params.authenticatedTenantId,
        idempotencyKey: trimmedKey,
        requestDigest,
        operation: request.payload,
        correlationId,
        onFrame: params.onFrame,
      });
      resolveOuter(fresh);
      return fresh;
    } catch (err: unknown) {
      this.recordSpan(
        "f02.execute.error",
        params.authenticatedTenantId,
        "ERROR",
        performance.now() - startMs,
        {
          operation: request.payload.operation,
        }
      );
      rejectOuter(err);
      throw err;
    } finally {
      this.inFlight.delete(compositeKey);
    }
  }

  public async *executeBidiStream(params: {
    readonly authenticatedTenantId: string;
    readonly idempotencyKey: string;
    readonly rawBody: unknown;
    readonly correlationId?: string;
  }): AsyncGenerator<F02BidiStreamFrame, void, void> {
    const queue: F02BidiStreamFrame[] = [];
    let wake: (() => void) | null = null;
    const streamState = { finished: false };

    const push = (frame: F02BidiStreamFrame): void => {
      queue.push(frame);
      if (wake !== null) {
        const fn = wake;
        wake = null;
        fn();
      }
    };

    const run = async (): Promise<void> => {
      const fallbackCorrelationId =
        params.correlationId ?? `corr_${sha256Hex(params.idempotencyKey).slice(0, 16)}`;
      push({
        event: "ack",
        data: {
          featureId: F02_FEATURE_ID,
          contract: OWN19_CONTRACT_ID,
          idempotencyKey: params.idempotencyKey,
          correlationId: fallbackCorrelationId,
        },
      });
      try {
        const res = await this.execute({
          authenticatedTenantId: params.authenticatedTenantId,
          idempotencyKey: params.idempotencyKey,
          rawBody: params.rawBody,
          correlationId: params.correlationId,
          onFrame: push,
        });
        push({ event: "cloudevent", data: res.cloudEvent });
        push({
          event: "done",
          data: {
            correlationId: res.correlationId,
            httpStatus: res.httpStatus,
            status: res.state.status,
            replayed: res.replayed,
            auditChecksum: res.state.audit_checksum,
          },
        });
      } catch (err: unknown) {
        const envelope = this.toErrorEnvelope(err, fallbackCorrelationId);
        push({ event: "error", data: envelope });
        push({
          event: "done",
          data: {
            correlationId: fallbackCorrelationId,
            httpStatus: envelope.httpStatus ?? 500,
            status: "FAILED",
            replayed: false,
          },
        });
      } finally {
        streamState.finished = true;
        if (wake !== null) {
          const fn = wake;
          wake = null;
          fn();
        }
      }
    };

    const background = run();
    while (!streamState.finished || queue.length > 0) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      while (queue.length > 0) {
        const frame = queue.shift();
        if (frame !== undefined) {
          yield frame;
        }
      }
    }
    await background;
  }

  // ==========================================================================
  // Internal State Machine & Helpers
  // ==========================================================================

  private extractOpenMlsRoom(op: InAppMicroSurveyOperation): OpenMlsRoomMetadata | undefined {
    switch (op.operation) {
      case "evaluate_triggers":
      case "transform_stream_batch":
      case "submit_micro_response":
        return op.openMls;
      case "validate_e2ee_room":
        return op.room;
      case "health_probe":
      default:
        return undefined;
    }
  }

  private replayStoredRecord(
    stored: FmgmakeCoreF02StateRecord,
    requestDigest: string,
    correlationId: string
  ): F02ExecutionResult {
    let rawParsed: unknown;
    try {
      rawParsed = JSON.parse(stored.payload_json);
    } catch {
      throw new IdempotencyConflictError("Stored idempotency record is corrupted");
    }

    const storedEnvelopeSchema = z.object({
      requestDigest: z.string(),
      operation: z.enum([
        "evaluate_triggers",
        "transform_stream_batch",
        "submit_micro_response",
        "validate_e2ee_room",
        "health_probe",
      ]),
      httpStatus: z.number().int(),
      degradedFallbackUsed: z.boolean(),
      correlationId: z.string(),
      cloudEvent: F02CloudEventSchema.optional(),
      errorEnvelope: Ses2ErrorEnvelopeSchema.optional(),
    });

    const parsedEnvelope = storedEnvelopeSchema.safeParse(rawParsed);
    if (!parsedEnvelope.success) {
      throw new IdempotencyConflictError("Stored idempotency record has invalid shape");
    }

    const envData = parsedEnvelope.data;
    if (envData.requestDigest !== requestDigest) {
      throw new IdempotencyConflictError("Idempotency-Key reused with a different request payload", {
        idempotencyKey: stored.idempotency_key,
      });
    }

    const storedHttpStatus = envData.httpStatus;
    const storedDegraded = envData.degradedFallbackUsed;
    const storedCorrelationId = envData.correlationId.length > 0 ? envData.correlationId : correlationId;
    const storedOperation = envData.operation;
    const storedResult: F02OperationOutcome = null;
    const storedCloudEvent = envData.cloudEvent;
    const storedErrorEnvelope = envData.errorEnvelope;

    const cloudEvent =
      storedCloudEvent ??
      this.buildCloudEvent({
        record: stored,
        operation: storedOperation,
        correlationId: storedCorrelationId,
        degradedFallbackUsed: storedDegraded,
        result: storedResult,
        errorEnvelope: storedErrorEnvelope,
      });

    return {
      httpStatus: storedHttpStatus,
      state: stored,
      result: storedResult,
      cloudEvent,
      replayed: true,
      degradedFallbackUsed: storedDegraded,
      correlationId: storedCorrelationId,
      ...(storedErrorEnvelope !== undefined ? { errorEnvelope: storedErrorEnvelope } : {}),
    };
  }

  private async runStateMachine(params: {
    readonly authenticatedTenantId: string;
    readonly idempotencyKey: string;
    readonly requestDigest: string;
    readonly operation: InAppMicroSurveyOperation;
    readonly correlationId: string;
    readonly onFrame?: (frame: F02BidiStreamFrame) => void;
  }): Promise<F02ExecutionResult> {
    const { authenticatedTenantId, idempotencyKey, requestDigest, operation, correlationId, onFrame } =
      params;
    const recordId = `f02_${sha256Hex(`${authenticatedTenantId}:${idempotencyKey}`).slice(0, 24)}`;
    let previousChecksum: string | undefined;
    let latestRecord: FmgmakeCoreF02StateRecord | null = null;

    const checkpoint = async (
      status: FmgmakeCoreF02Status,
      envelope: StoredPayloadEnvelope,
      stepStartMs: number
    ): Promise<FmgmakeCoreF02StateRecord> => {
      const payloadJson = canonicalizeJson(envelope);
      const auditChecksum = computeAuditChecksum({
        tenantId: authenticatedTenantId,
        idempotencyKey,
        status,
        payloadJson,
        previousChecksum,
      });
      const record: FmgmakeCoreF02StateRecord = {
        id: recordId,
        tenant_id: authenticatedTenantId,
        idempotency_key: idempotencyKey,
        status,
        payload_json: payloadJson,
        audit_checksum: auditChecksum,
      };
      await this.store.upsert(record);
      previousChecksum = auditChecksum;
      latestRecord = record;

      this.recordSpan(
        `f02.state.${status.toLowerCase()}`,
        authenticatedTenantId,
        status === "FAILED" ? "ERROR" : "OK",
        performance.now() - stepStartMs,
        {
          operation: operation.operation,
          status,
        }
      );

      onFrame?.({
        event: "state_transition",
        data: {
          recordId,
          status,
          auditChecksum,
          operation: operation.operation,
        },
      });

      return record;
    };

    try {
      const t0 = performance.now();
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
        t0
      );

      // Validate OpenMLS no-downgrade if present
      const openMlsRoom = this.extractOpenMlsRoom(operation);
      if (openMlsRoom !== undefined) {
        const roomKey = `${authenticatedTenantId}\u0000${openMlsRoom.roomId}`;
        const existingRoom = this.knownOpenMlsRooms.get(roomKey);
        validateOpenMlsNoDowngrade(openMlsRoom, existingRoom);
      }

      const t1 = performance.now();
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
        t1
      );

      let outcome: F02OperationOutcome = null;
      let degradedFallbackUsed = false;
      let httpStatus = 200;

      const tExec = performance.now();
      if (operation.operation === "transform_stream_batch") {
        await checkpoint(
          "STREAMING",
          {
            requestDigest,
            operation: operation.operation,
            httpStatus: 202,
            degradedFallbackUsed: false,
            correlationId,
            result: null,
          },
          tExec
        );

        outcome = await runZeroCopyBackpressurePipeline({
          batchId: operation.batchId,
          chunks: operation.chunks,
          highWaterMark: operation.highWaterMark,
          workerConcurrency: operation.workerConcurrency,
          sliceSizeBytes: operation.sliceSizeBytes,
          onProgress: (progress) => {
            onFrame?.({ event: "progress", data: progress });
          },
        });
        if (operation.openMls !== undefined) {
          this.knownOpenMlsRooms.set(`${authenticatedTenantId}\u0000${operation.openMls.roomId}`, {
            ...operation.openMls,
          });
        }
      } else {
        await checkpoint(
          "EXECUTING",
          {
            requestDigest,
            operation: operation.operation,
            httpStatus: 202,
            degradedFallbackUsed: false,
            correlationId,
            result: null,
          },
          tExec
        );

        switch (operation.operation) {
          case "evaluate_triggers": {
            const evalRes = await this.adapter.evaluateTriggers({
              tenantId: authenticatedTenantId,
              events: operation.events,
              rules: operation.rules,
              consistency: operation.consistency,
              zedToken: operation.zedToken,
              correlationId,
            });
            outcome = evalRes;
            degradedFallbackUsed = evalRes.degradedFallbackUsed;
            if (operation.openMls !== undefined) {
              this.knownOpenMlsRooms.set(`${authenticatedTenantId}\u0000${operation.openMls.roomId}`, {
                ...operation.openMls,
              });
            }
            break;
          }

          case "submit_micro_response": {
            const subRes = await this.adapter.submitMicroResponse({
              tenantId: authenticatedTenantId,
              surveyId: operation.surveyId,
              userId: operation.userId,
              answers: operation.answers,
              zedToken: operation.zedToken,
              correlationId,
            });
            outcome = subRes;
            degradedFallbackUsed = false;
            if (operation.openMls !== undefined) {
              this.knownOpenMlsRooms.set(`${authenticatedTenantId}\u0000${operation.openMls.roomId}`, {
                ...operation.openMls,
              });
            }
            break;
          }

          case "validate_e2ee_room": {
            const roomKey = `${authenticatedTenantId}\u0000${operation.room.roomId}`;
            const existingRoom = this.knownOpenMlsRooms.get(roomKey);
            const validationRes = this.adapter.validateE2eeRoom({
              room: operation.room,
              existingRoom,
            });
            outcome = validationRes;
            this.knownOpenMlsRooms.set(roomKey, { ...operation.room });
            break;
          }

          case "health_probe": {
            const probeRes = await this.adapter.probeHealth(correlationId);
            outcome = probeRes;
            degradedFallbackUsed = probeRes.degradedFallbackUsed;
            httpStatus = probeRes.healthy ? 200 : 503;
            break;
          }
        }
      }

      const terminalStatus: FmgmakeCoreF02Status = degradedFallbackUsed ? "DEGRADED_COMPLETED" : "COMPLETED";
      const provisionalEnvelope: StoredPayloadEnvelope = {
        requestDigest,
        operation: operation.operation,
        httpStatus,
        degradedFallbackUsed,
        correlationId,
        result: outcome,
      };
      const provisionalPayload = canonicalizeJson(provisionalEnvelope);
      const provisionalChecksum = computeAuditChecksum({
        tenantId: authenticatedTenantId,
        idempotencyKey,
        status: terminalStatus,
        payloadJson: provisionalPayload,
        previousChecksum,
      });

      const cloudEvent = this.buildCloudEvent({
        record: {
          id: recordId,
          tenant_id: authenticatedTenantId,
          idempotency_key: idempotencyKey,
          status: terminalStatus,
          payload_json: provisionalPayload,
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
        tExec
      );

      return {
        httpStatus,
        state: finalRecord,
        result: outcome,
        cloudEvent: {
          ...cloudEvent,
          auditchecksum: finalRecord.audit_checksum,
        },
        replayed: false,
        degradedFallbackUsed,
        correlationId,
      };
    } catch (err: unknown) {
      const tErr = performance.now();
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

      const currentRecord = latestRecord as FmgmakeCoreF02StateRecord | null;
      const failedRecord =
        currentRecord !== null && VALID_TRANSITIONS[currentRecord.status].includes("FAILED")
          ? await checkpoint("FAILED", { ...failedEnvelope, cloudEvent: failedCloudEvent }, tErr)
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

  private buildCloudEvent(params: {
    readonly record: FmgmakeCoreF02StateRecord;
    readonly operation: InAppMicroSurveyOperation["operation"];
    readonly correlationId: string;
    readonly degradedFallbackUsed: boolean;
    readonly result: F02OperationOutcome;
    readonly errorEnvelope?: Ses2ErrorEnvelope;
  }): F02CloudEvent {
    return {
      specversion: F02_CLOUDEVENT_SPECVERSION,
      id: `evt_${sha256Hex(`${params.record.id}:${params.record.status}:${params.correlationId}`).slice(0, 24)}`,
      source: `urn:meridian:${OWN19_OWNER}:${F02_FEATURE_ID}`,
      type: F02_CLOUDEVENT_TYPE,
      datacontenttype: "application/json",
      time: new Date().toISOString(),
      subject: `${params.record.tenant_id}/${params.operation}/${params.record.id}`,
      tenantid: params.record.tenant_id,
      correlationid: params.correlationId,
      auditchecksum: params.record.audit_checksum,
      data: {
        featureId: F02_FEATURE_ID,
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

  private recordSpan(
    name: string,
    tenantId: string,
    status: "OK" | "ERROR",
    durationMs: number,
    attributes: Readonly<Record<string, string | number | boolean>>
  ): void {
    const timestamp = new Date().toISOString();
    const digest = sha256Hex(`${name}:${tenantId}:${timestamp}:${durationMs}`);
    this.spanBuffer.record({
      spanId: digest.slice(0, 16),
      traceId: digest.slice(0, 32),
      name,
      tenantId,
      status,
      durationMs: Number(durationMs.toFixed(3)),
      timestamp,
      attributes,
    });
  }

  private toErrorEnvelope(err: unknown, correlationId: string): Ses2ErrorEnvelope {
    const timestamp = new Date().toISOString();
    if (
      err instanceof TenantIsolationError ||
      err instanceof IdempotencyConflictError ||
      err instanceof SchemaValidationError ||
      err instanceof ChecksumMismatchError
    ) {
      return {
        code: err.code,
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: err.message,
        httpStatus: err.httpStatus,
        timestamp,
        ...(err.details !== undefined ? { details: { ...err.details } } : {}),
      };
    }

    if (err instanceof Error && err.name === "OpenMlsDowngradeError") {
      return {
        code: "OWN19_E2EE_DOWNGRADE_FORBIDDEN",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: err.message,
        httpStatus: 422,
        timestamp,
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
        retryable,
        degraded_fallback_used: degradedFallbackUsed,
        correlation_id: correlationId,
        message: err.message || "OWN-19 provider unavailable",
        httpStatus: 503,
        timestamp,
        details: { errorName: err.name },
      };
    }

    return {
      code: OWN19_PROVIDER_UNAVAILABLE_CODE,
      retryable: true,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message: "Unexpected error executing In-App Behavioral Micro-Surveys operation",
      httpStatus: 503,
      timestamp,
    };
  }
}

export function createInAppBehavioralMicroSurveysService(
  config: InAppMicroSurveyServiceConfig
): InAppBehavioralMicroSurveysService {
  return new InAppBehavioralMicroSurveysService(config);
}
