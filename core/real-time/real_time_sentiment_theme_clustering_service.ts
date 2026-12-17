import { z } from "zod";
import {
  type AdapterInferenceResult,
  type PoolCircuitState,
  RealTimeSentimentThemeAdapter,
} from "./real_time_sentiment_theme_clustering_adapter";
import {
  type F04CloudEvent,
  F04CloudEventSchema,
  type F04StateRecord,
  F04StateRecordSchema,
  type F04StateStatus,
  F04_CLOUDEVENT_SOURCE,
  F04_CLOUDEVENT_TYPE,
  F04_CONTRACT_VERSION,
  F04_ENTITY_NAME,
  F04_FEATURE_ID,
  type ResponseSentimentScore,
  ResponseSentimentScoreSchema,
  type SentimentClusteringRequest,
  SentimentClusteringRequestSchema,
  type ThemeCluster,
  ThemeClusterSchema,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  sha256Hex,
} from "./real_time_sentiment_theme_clustering_schema";

export class SchemaValidationError extends Error {
  public readonly code = "F04_SCHEMA_VALIDATION_ERROR" as const;
  public readonly issues: readonly { readonly path: string; readonly message: string }[];

  constructor(issues: readonly { readonly path: string; readonly message: string }[]) {
    super(`Schema validation failed (${issues.length} issue(s))`);
    this.name = "SchemaValidationError";
    this.issues = issues;
  }
}

export class TenantIsolationError extends Error {
  public readonly code = "F04_TENANT_ISOLATION_VIOLATION" as const;

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export class IdempotencyConflictError extends Error {
  public readonly code = "F04_IDEMPOTENCY_CONFLICT" as const;

  constructor(idempotencyKey: string) {
    super(`Idempotency-Key "${idempotencyKey}" was already used with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export class ChecksumMismatchError extends Error {
  public readonly code = "F04_AUDIT_CHECKSUM_MISMATCH" as const;

  constructor(recordId: string) {
    super(`Audit checksum verification failed for state record ${recordId}`);
    this.name = "ChecksumMismatchError";
  }
}

export interface F04StateStore {
  getByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<F04StateRecord | null>;
  upsert(record: F04StateRecord): Promise<void>;
}

export class InMemoryF04StateStore implements F04StateStore {
  private readonly records = new Map<string, F04StateRecord>();

  public async getByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<F04StateRecord | null> {
    const rec = this.records.get(`${tenantId}::${idempotencyKey}`);
    return rec ? { ...rec } : null;
  }

  public async upsert(record: F04StateRecord): Promise<void> {
    this.records.set(`${record.tenant_id}::${record.idempotency_key}`, { ...record });
  }

  public tamperChecksum(tenantId: string, idempotencyKey: string, badChecksum: string): void {
    const key = `${tenantId}::${idempotencyKey}`;
    const existing = this.records.get(key);
    if (existing) {
      this.records.set(key, { ...existing, audit_checksum: badChecksum });
    }
  }
}

export interface WebhookDispatchReceipt {
  readonly url: string;
  readonly signingKeyId: string;
  readonly payloadSignatureHex: string;
  readonly dispatched: boolean;
}

const WebhookDispatchReceiptSchema = z.object({
  url: z.string().url(),
  signingKeyId: z.string().min(1),
  payloadSignatureHex: z.string().regex(/^[a-f0-9]{64}$/),
  dispatched: z.boolean(),
});

const StoredPayloadSchema = z.object({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  surveyId: z.string().min(1),
  scores: z.array(ResponseSentimentScoreSchema),
  themes: z.array(ThemeClusterSchema),
  cloudEvent: F04CloudEventSchema,
  degradedFallback: z.boolean(),
  fallbackReason: z.string().optional(),
  schemaComplianceRate: z.number().min(0).max(1),
  webhookReceipt: WebhookDispatchReceiptSchema.optional(),
});

type StoredPayload = z.infer<typeof StoredPayloadSchema>;

export interface SentimentProgressFrame {
  readonly stage: "SCORING" | "SPAN_GROUNDED" | "CLUSTERED" | "COMPLETED";
  readonly sequence: number;
  readonly surveyId: string;
  readonly responseCount: number;
  readonly themeCount?: number;
  readonly degradedFallback?: boolean;
  readonly timestampIso: string;
}

export interface SentimentClusteringResult {
  readonly featureId: typeof F04_FEATURE_ID;
  readonly contractVersion: typeof F04_CONTRACT_VERSION;
  readonly entityName: typeof F04_ENTITY_NAME;
  readonly stateRecordId: string;
  readonly status: F04StateStatus;
  readonly auditChecksum: string;
  readonly idempotentReplay: boolean;
  readonly tenantId: string;
  readonly surveyId: string;
  readonly scores: readonly ResponseSentimentScore[];
  readonly themes: readonly ThemeCluster[];
  readonly cloudEvent: F04CloudEvent;
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
  readonly schemaComplianceRate: number;
  readonly inferenceLatencyMs: number;
  readonly webhookReceipt?: WebhookDispatchReceipt;
  readonly progressFrames: readonly SentimentProgressFrame[];
}

export class RealTimeSentimentThemeClusteringService {
  private readonly adapter: RealTimeSentimentThemeAdapter;
  private readonly store: F04StateStore;
  private readonly inFlight = new Map<string, Promise<SentimentClusteringResult>>();
  private readonly now: () => number;

  constructor(params?: {
    readonly adapter?: RealTimeSentimentThemeAdapter;
    readonly store?: F04StateStore;
    readonly now?: () => number;
  }) {
    this.adapter = params?.adapter ?? new RealTimeSentimentThemeAdapter();
    this.store = params?.store ?? new InMemoryF04StateStore();
    this.now = params?.now ?? (() => Date.now());
  }

  public getPoolCircuitState(): PoolCircuitState {
    return this.adapter.getCircuitState();
  }

  public async executeClustering(params: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly rawPayload: unknown;
  }): Promise<SentimentClusteringResult> {
    const startedAt = this.now();
    const parsed = SentimentClusteringRequestSchema.safeParse(params.rawPayload);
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

    const existing = await this.store.getByIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return this.replayStoredRecord(existing, params.tenantId, requestHash, startedAt);
    }

    const pending = this.inFlight.get(flightKey);
    if (pending) {
      const res = await pending;
      const storedAfter = await this.store.getByIdempotencyKey(params.tenantId, params.idempotencyKey);
      if (storedAfter) {
        return this.replayStoredRecord(storedAfter, params.tenantId, requestHash, startedAt);
      }
      return { ...res, idempotentReplay: true };
    }

    const work = this.runFreshExecution(
      params.tenantId,
      params.idempotencyKey,
      params.correlationId,
      request,
      requestHash,
      startedAt
    );

    const tracked = work.finally(() => {
      this.inFlight.delete(flightKey);
    });
    tracked.catch(() => undefined);
    this.inFlight.set(flightKey, tracked);
    return tracked;
  }

  private async runFreshExecution(
    tenantId: string,
    idempotencyKey: string,
    correlationId: string,
    request: SentimentClusteringRequest,
    requestHash: string,
    startedAt: number
  ): Promise<SentimentClusteringResult> {
    const rebac = await this.adapter.verifyTenantRebac({
      tenantId,
      surveyId: request.surveyId,
      action: "sentiment:analyze",
    });
    if (!rebac.allowed) {
      throw new TenantIsolationError(`OWN-19 ReBAC denied sentiment:analyze for tenant ${tenantId}`);
    }

    const recordId = `f04_${sha256Hex(`${tenantId}:${idempotencyKey}`).slice(0, 20)}`;
    const progressFrames: SentimentProgressFrame[] = [];

    await this.persistState({
      id: recordId,
      tenantId,
      idempotencyKey,
      status: "SCORING",
      payloadJson: canonicalJsonStringify({ requestHash, surveyId: request.surveyId }),
      createdAtMs: startedAt,
    });

    progressFrames.push({
      stage: "SCORING",
      sequence: 1,
      surveyId: request.surveyId,
      responseCount: request.responses.length,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const inference: AdapterInferenceResult = await this.adapter.analyzeWithFallback({
      tenantId,
      surveyId: request.surveyId,
      responses: request.responses,
      maxThemes: request.maxThemes,
      minConfidence: request.minConfidence,
      correlationId,
    });

    progressFrames.push({
      stage: "SPAN_GROUNDED",
      sequence: 2,
      surveyId: request.surveyId,
      responseCount: inference.output.scores.length,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const filteredThemes = inference.output.themes.filter(
      (t) => t.calibratedConfidence >= request.minConfidence
    );

    progressFrames.push({
      stage: "CLUSTERED",
      sequence: 3,
      surveyId: request.surveyId,
      responseCount: inference.output.scores.length,
      themeCount: filteredThemes.length,
      degradedFallback: inference.degradedFallback,
      timestampIso: new Date(this.now()).toISOString(),
    });

    const cloudEvent: F04CloudEvent = {
      specversion: "1.0",
      id: `evt_f04_${sha256Hex(`${recordId}:${requestHash}`).slice(0, 20)}`,
      type: F04_CLOUDEVENT_TYPE,
      source: F04_CLOUDEVENT_SOURCE,
      subject: `${tenantId}/${request.surveyId}`,
      time: new Date(this.now()).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: F04_FEATURE_ID,
        contractVersion: F04_CONTRACT_VERSION,
        tenantId,
        surveyId: request.surveyId,
        responseCount: request.responses.length,
        themeCount: filteredThemes.length,
        schemaComplianceRate: inference.schemaComplianceRate,
        degradedFallback: inference.degradedFallback,
        correlationId,
      },
    };

    const webhookReceipt: WebhookDispatchReceipt | undefined = request.webhookCallback
      ? {
          url: request.webhookCallback.url,
          signingKeyId: request.webhookCallback.signingKeyId,
          payloadSignatureHex: sha256Hex(
            `${request.webhookCallback.signingKeyId}:${canonicalJsonStringify(cloudEvent)}`
          ),
          dispatched: true,
        }
      : undefined;

    const finalStatus: F04StateStatus = inference.degradedFallback ? "DEGRADED_FALLBACK" : "COMPLETED";
    const stored: StoredPayload = {
      requestHash,
      surveyId: request.surveyId,
      scores: [...inference.output.scores],
      themes: filteredThemes,
      cloudEvent,
      degradedFallback: inference.degradedFallback,
      fallbackReason: inference.fallbackReason,
      schemaComplianceRate: inference.schemaComplianceRate,
      webhookReceipt,
    };

    const finalRecord = await this.persistState({
      id: recordId,
      tenantId,
      idempotencyKey,
      status: finalStatus,
      payloadJson: canonicalJsonStringify(stored),
      createdAtMs: startedAt,
    });

    progressFrames.push({
      stage: "COMPLETED",
      sequence: 4,
      surveyId: request.surveyId,
      responseCount: request.responses.length,
      themeCount: filteredThemes.length,
      degradedFallback: inference.degradedFallback,
      timestampIso: new Date(this.now()).toISOString(),
    });

    return {
      featureId: F04_FEATURE_ID,
      contractVersion: F04_CONTRACT_VERSION,
      entityName: F04_ENTITY_NAME,
      stateRecordId: finalRecord.id,
      status: finalRecord.status,
      auditChecksum: finalRecord.audit_checksum,
      idempotentReplay: false,
      tenantId,
      surveyId: request.surveyId,
      scores: inference.output.scores,
      themes: filteredThemes,
      cloudEvent,
      degradedFallback: inference.degradedFallback,
      fallbackReason: inference.fallbackReason,
      schemaComplianceRate: inference.schemaComplianceRate,
      inferenceLatencyMs: Math.max(0, this.now() - startedAt),
      webhookReceipt,
      progressFrames,
    };
  }

  private replayStoredRecord(
    record: F04StateRecord,
    tenantId: string,
    requestHash: string,
    startedAt: number
  ): SentimentClusteringResult {
    const validated = F04StateRecordSchema.parse(record);
    if (validated.tenant_id !== tenantId) {
      throw new TenantIsolationError("Stored state record belongs to a different tenant");
    }

    const expectedChecksum = computeAuditChecksum({
      id: validated.id,
      tenant_id: validated.tenant_id,
      idempotency_key: validated.idempotency_key,
      status: validated.status,
      payload_json: validated.payload_json,
    });
    if (expectedChecksum !== validated.audit_checksum) {
      throw new ChecksumMismatchError(validated.id);
    }

    const decoded: unknown = JSON.parse(validated.payload_json);
    const parsed = StoredPayloadSchema.safeParse(decoded);
    if (!parsed.success) {
      throw new ChecksumMismatchError(validated.id);
    }
    const stored = parsed.data;
    if (stored.requestHash !== requestHash) {
      throw new IdempotencyConflictError(validated.idempotency_key);
    }

    return {
      featureId: F04_FEATURE_ID,
      contractVersion: F04_CONTRACT_VERSION,
      entityName: F04_ENTITY_NAME,
      stateRecordId: validated.id,
      status: validated.status,
      auditChecksum: validated.audit_checksum,
      idempotentReplay: true,
      tenantId: validated.tenant_id,
      surveyId: stored.surveyId,
      scores: stored.scores,
      themes: stored.themes,
      cloudEvent: stored.cloudEvent,
      degradedFallback: stored.degradedFallback,
      fallbackReason: stored.fallbackReason,
      schemaComplianceRate: stored.schemaComplianceRate,
      inferenceLatencyMs: Math.max(0, this.now() - startedAt),
      webhookReceipt: stored.webhookReceipt,
      progressFrames: [
        {
          stage: "COMPLETED",
          sequence: 1,
          surveyId: stored.surveyId,
          responseCount: stored.scores.length,
          themeCount: stored.themes.length,
          degradedFallback: stored.degradedFallback,
          timestampIso: new Date(this.now()).toISOString(),
        },
      ],
    };
  }

  private async persistState(params: {
    readonly id: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F04StateStatus;
    readonly payloadJson: string;
    readonly createdAtMs: number;
  }): Promise<F04StateRecord> {
    const auditChecksum = computeAuditChecksum({
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: params.payloadJson,
    });
    const record: F04StateRecord = {
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: params.payloadJson,
      audit_checksum: auditChecksum,
      created_at_ms: params.createdAtMs,
      updated_at_ms: this.now(),
    };
    await this.store.upsert(record);
    return record;
  }
}
