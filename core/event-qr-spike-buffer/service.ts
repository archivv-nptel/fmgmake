import {
  type BatchUpsertAdapter,
  type BatchUpsertOutcome,
  type BufferMetrics,
  type BufferedSubmission,
  type CampaignBufferConfig,
  type CampaignQueueStatus,
  type ConfigureCampaignInput,
  DEFAULT_BUFFER_CONFIG,
  type EnqueueReceipt,
  type FlushBatchInput,
  type FlushBatchResult,
  type QrSubmissionInput,
  RATE_LIMIT_ALGORITHMS,
  type RateLimitAlgorithm,
  type ReceiptSummary,
  type RetryFailedInput,
  type RetryFailedResult,
  type SpikeBufferErrorCode,
} from "./types";

const FNV_OFFSET_BASIS_A = 0x811c9dc5;
const FNV_OFFSET_BASIS_B = 0x050c5d1f;
const FNV_PRIME_32 = 0x01000193;

interface MutableMetrics {
  queued: number;
  flushed: number;
  retried: number;
  deadLettered: number;
  peakDepth: number;
  deduplicated: number;
  rateLimited: number;
}

interface RateLimiterState {
  tokens: number;
  lastRefillMs: number;
  windowTimestamps: number[];
}

interface CampaignBucket {
  config: CampaignBufferConfig;
  queue: BufferedSubmission[];
  retryQueue: BufferedSubmission[];
  deadLetterQueue: BufferedSubmission[];
  byIdempotencyKey: Map<string, BufferedSubmission>;
  byId: Map<string, BufferedSubmission>;
  rateLimiter: RateLimiterState;
  metrics: MutableMetrics;
  sequence: number;
}

interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterMs: number;
}

export class SpikeBufferError extends Error {
  readonly code: SpikeBufferErrorCode;
  readonly statusCode: number;

  constructor(code: SpikeBufferErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "SpikeBufferError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME_32) >>> 0;
  }
  return hash;
}

export function computeFnv1aReceiptToken(
  tenantId: string,
  campaignId: string,
  idempotencyKey: string,
  qrCodeId: string
): string {
  const canonical = `${tenantId}|${campaignId}|${idempotencyKey}|${qrCodeId}`;
  const partA = fnv1a32(canonical, FNV_OFFSET_BASIS_A).toString(16).padStart(8, "0");
  const partB = fnv1a32(`${canonical}|v1`, FNV_OFFSET_BASIS_B).toString(16).padStart(8, "0");
  return `qrrcpt_${partA}${partB}`;
}

function assertNonEmptyString(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new SpikeBufferError("INVALID_INPUT", `${fieldName} must be a non-empty string`, 400);
  }
  return trimmed;
}

function assertPositiveInt(value: number | undefined, fallback: number, fieldName: string): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new SpikeBufferError("INVALID_INPUT", `${fieldName} must be a positive integer`, 400);
  }
  return value;
}

function assertAlgorithm(
  value: RateLimitAlgorithm | undefined,
  fallback: RateLimitAlgorithm
): RateLimitAlgorithm {
  if (value === undefined) {
    return fallback;
  }
  if (!RATE_LIMIT_ALGORITHMS.includes(value)) {
    throw new SpikeBufferError("INVALID_INPUT", "algorithm must be token_bucket or sliding_window", 400);
  }
  return value;
}

function defaultBatchUpsertAdapter(
  _tenantId: string,
  _campaignId: string,
  batch: readonly BufferedSubmission[]
): BatchUpsertOutcome {
  return {
    upsertedIds: batch.map((item) => item.id),
  };
}

function evaluateTokenBucket(
  state: RateLimiterState,
  config: CampaignBufferConfig,
  nowMs: number
): RateLimitDecision {
  const elapsedMs = Math.max(0, nowMs - state.lastRefillMs);
  const refill = (elapsedMs / 1_000) * config.rateLimitPerSecond;
  state.tokens = Math.min(config.burstCapacity, state.tokens + refill);
  state.lastRefillMs = nowMs;

  if (state.tokens >= 1) {
    state.tokens -= 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  const deficit = 1 - state.tokens;
  const retryAfterMs = Math.max(1, Math.ceil((deficit / config.rateLimitPerSecond) * 1_000));
  return { allowed: false, retryAfterMs };
}

function evaluateSlidingWindow(
  state: RateLimiterState,
  config: CampaignBufferConfig,
  nowMs: number
): RateLimitDecision {
  const cutoffMs = nowMs - config.windowMs;
  const active = state.windowTimestamps.filter((timestamp) => timestamp > cutoffMs);
  state.windowTimestamps = active;

  if (active.length < config.burstCapacity) {
    active.push(nowMs);
    return { allowed: true, retryAfterMs: 0 };
  }

  const oldest = active[0];
  const retryAfterMs = oldest === undefined ? config.windowMs : Math.max(1, oldest + config.windowMs - nowMs);
  return { allowed: false, retryAfterMs };
}

function checkRateLimit(bucket: CampaignBucket, nowMs: number): RateLimitDecision {
  if (bucket.config.algorithm === "sliding_window") {
    return evaluateSlidingWindow(bucket.rateLimiter, bucket.config, nowMs);
  }
  return evaluateTokenBucket(bucket.rateLimiter, bucket.config, nowMs);
}

function createEmptyMetrics(): MutableMetrics {
  return {
    queued: 0,
    flushed: 0,
    retried: 0,
    deadLettered: 0,
    peakDepth: 0,
    deduplicated: 0,
    rateLimited: 0,
  };
}

function snapshotMetrics(bucket: CampaignBucket): BufferMetrics {
  return {
    queued: bucket.metrics.queued,
    flushed: bucket.metrics.flushed,
    retried: bucket.metrics.retried,
    deadLettered: bucket.metrics.deadLettered,
    peakDepth: bucket.metrics.peakDepth,
    deduplicated: bucket.metrics.deduplicated,
    rateLimited: bucket.metrics.rateLimited,
    currentDepth: bucket.queue.length,
    retryQueueDepth: bucket.retryQueue.length,
    deadLetterDepth: bucket.deadLetterQueue.length,
  };
}

function buildRecentReceipts(bucket: CampaignBucket): readonly ReceiptSummary[] {
  const entries = Array.from(bucket.byId.values());
  return entries
    .toSorted((left, right) => left.id.localeCompare(right.id))
    .slice(-25)
    .map((item) => ({
      submissionId: item.id,
      receiptToken: item.receiptToken,
      status: item.status,
    }));
}

function recordSubmissionUpdate(bucket: CampaignBucket, updated: BufferedSubmission): void {
  bucket.byId.set(updated.id, updated);
  bucket.byIdempotencyKey.set(updated.idempotencyKey, updated);
}

function handleFailedSubmission(
  bucket: CampaignBucket,
  submission: BufferedSubmission,
  reason: string,
  nowMs: number,
  retriedIds: string[],
  deadLetteredIds: string[]
): void {
  const nextAttempts = submission.attempts + 1;
  const exhausted = nextAttempts >= bucket.config.maxRetries;
  const updated: BufferedSubmission = {
    ...submission,
    attempts: nextAttempts,
    status: exhausted ? "dead_lettered" : "retrying",
    updatedAtMs: nowMs,
    lastError: reason,
  };
  recordSubmissionUpdate(bucket, updated);

  if (exhausted) {
    bucket.deadLetterQueue.push(updated);
    bucket.metrics.deadLettered += 1;
    deadLetteredIds.push(updated.id);
    return;
  }

  bucket.retryQueue.push(updated);
  bucket.metrics.retried += 1;
  retriedIds.push(updated.id);
}

export class EventQrSpikeBufferService {
  private readonly tenants = new Map<string, Map<string, CampaignBucket>>();
  private readonly upsertAdapter: BatchUpsertAdapter;

  constructor(upsertAdapter?: BatchUpsertAdapter) {
    this.upsertAdapter = upsertAdapter ?? defaultBatchUpsertAdapter;
  }

  configureCampaign(input: ConfigureCampaignInput): CampaignBufferConfig {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const campaignId = assertNonEmptyString(input.campaignId, "campaignId");
    const nowMs = input.nowMs ?? Date.now();

    const tenantMap = this.getOrCreateTenantMap(tenantId);
    const existing = tenantMap.get(campaignId);
    const base = existing ? existing.config : DEFAULT_BUFFER_CONFIG;

    const rateLimitPerSecond = assertPositiveInt(
      input.rateLimitPerSecond,
      base.rateLimitPerSecond,
      "rateLimitPerSecond"
    );
    const burstDefault = existing ? base.burstCapacity : rateLimitPerSecond;
    const config: CampaignBufferConfig = {
      tenantId,
      campaignId,
      maxQueueDepth: assertPositiveInt(input.maxQueueDepth, base.maxQueueDepth, "maxQueueDepth"),
      batchSize: assertPositiveInt(input.batchSize, base.batchSize, "batchSize"),
      rateLimitPerSecond,
      burstCapacity: assertPositiveInt(input.burstCapacity, burstDefault, "burstCapacity"),
      windowMs: assertPositiveInt(input.windowMs, base.windowMs, "windowMs"),
      algorithm: assertAlgorithm(input.algorithm, base.algorithm),
      maxRetries: assertPositiveInt(input.maxRetries, base.maxRetries, "maxRetries"),
      createdAtMs: existing ? existing.config.createdAtMs : nowMs,
      updatedAtMs: nowMs,
    };

    if (existing) {
      existing.config = config;
      existing.rateLimiter.tokens = Math.min(existing.rateLimiter.tokens, config.burstCapacity);
      return config;
    }

    tenantMap.set(campaignId, {
      config,
      queue: [],
      retryQueue: [],
      deadLetterQueue: [],
      byIdempotencyKey: new Map<string, BufferedSubmission>(),
      byId: new Map<string, BufferedSubmission>(),
      rateLimiter: {
        tokens: config.burstCapacity,
        lastRefillMs: nowMs,
        windowTimestamps: [],
      },
      metrics: createEmptyMetrics(),
      sequence: 0,
    });
    return config;
  }

  enqueueSubmission(input: QrSubmissionInput): EnqueueReceipt {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const campaignId = assertNonEmptyString(input.campaignId, "campaignId");
    const idempotencyKey = assertNonEmptyString(input.idempotencyKey, "idempotencyKey");
    const qrCodeId = assertNonEmptyString(input.qrCodeId, "qrCodeId");
    const nowMs = input.submittedAtMs ?? Date.now();

    const bucket = this.getOrCreateDefaultBucket(tenantId, campaignId, nowMs);
    const existing = bucket.byIdempotencyKey.get(idempotencyKey);
    if (existing !== undefined) {
      bucket.metrics.deduplicated += 1;
      return {
        accepted: true,
        deduplicated: true,
        rateLimited: false,
        queueFull: false,
        receiptToken: existing.receiptToken,
        submissionId: existing.id,
        status: existing.status,
        queueDepth: bucket.queue.length,
        retryAfterMs: 0,
        issuedAtMs: nowMs,
      };
    }

    const rateDecision = checkRateLimit(bucket, nowMs);
    if (!rateDecision.allowed) {
      bucket.metrics.rateLimited += 1;
      return {
        accepted: false,
        deduplicated: false,
        rateLimited: true,
        queueFull: false,
        receiptToken: "",
        submissionId: "",
        status: "rejected",
        queueDepth: bucket.queue.length,
        retryAfterMs: rateDecision.retryAfterMs,
        issuedAtMs: nowMs,
      };
    }

    if (bucket.queue.length >= bucket.config.maxQueueDepth) {
      return {
        accepted: false,
        deduplicated: false,
        rateLimited: false,
        queueFull: true,
        receiptToken: "",
        submissionId: "",
        status: "rejected",
        queueDepth: bucket.queue.length,
        retryAfterMs: 1_000,
        issuedAtMs: nowMs,
      };
    }

    bucket.sequence += 1;
    const submissionId = `${tenantId}:${campaignId}:${String(bucket.sequence).padStart(8, "0")}`;
    const receiptToken = computeFnv1aReceiptToken(tenantId, campaignId, idempotencyKey, qrCodeId);
    const submission: BufferedSubmission = {
      id: submissionId,
      tenantId,
      campaignId,
      idempotencyKey,
      qrCodeId,
      receiptToken,
      payload: { ...input.payload },
      status: "queued",
      attempts: 0,
      enqueuedAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    bucket.queue.push(submission);
    recordSubmissionUpdate(bucket, submission);
    bucket.metrics.queued += 1;
    bucket.metrics.peakDepth = Math.max(bucket.metrics.peakDepth, bucket.queue.length);

    return {
      accepted: true,
      deduplicated: false,
      rateLimited: false,
      queueFull: false,
      receiptToken,
      submissionId,
      status: "queued",
      queueDepth: bucket.queue.length,
      retryAfterMs: 0,
      issuedAtMs: nowMs,
    };
  }

  async flushBatch(input: FlushBatchInput): Promise<FlushBatchResult> {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const campaignId = assertNonEmptyString(input.campaignId, "campaignId");
    const nowMs = input.nowMs ?? Date.now();
    const bucket = this.requireBucket(tenantId, campaignId);

    const limit = assertPositiveInt(input.maxBatchSize, bucket.config.batchSize, "maxBatchSize");
    const batch = bucket.queue.splice(0, limit);
    if (batch.length === 0) {
      return {
        tenantId,
        campaignId,
        attempted: 0,
        flushed: 0,
        retried: 0,
        deadLettered: 0,
        remainingQueueDepth: bucket.queue.length,
        flushedIds: [],
        retriedIds: [],
        deadLetteredIds: [],
      };
    }

    const outcome = await this.executeBatchUpsert(tenantId, campaignId, batch, input);
    return this.applyFlushOutcome(bucket, batch, outcome, nowMs);
  }

  retryFailed(input: RetryFailedInput): RetryFailedResult {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const campaignId = assertNonEmptyString(input.campaignId, "campaignId");
    const nowMs = input.nowMs ?? Date.now();
    const bucket = this.requireBucket(tenantId, campaignId);

    const requeuedIds: string[] = [];
    this.drainRetrySource(bucket, bucket.retryQueue, false, nowMs, requeuedIds);

    if (input.includeDeadLetter) {
      this.drainRetrySource(bucket, bucket.deadLetterQueue, true, nowMs, requeuedIds);
    }

    bucket.metrics.peakDepth = Math.max(bucket.metrics.peakDepth, bucket.queue.length);
    return {
      tenantId,
      campaignId,
      requeuedCount: requeuedIds.length,
      requeuedIds,
      queueDepth: bucket.queue.length,
    };
  }

  getStatus(tenantIdInput: string, campaignIdInput: string): CampaignQueueStatus {
    const tenantId = assertNonEmptyString(tenantIdInput, "tenantId");
    const campaignId = assertNonEmptyString(campaignIdInput, "campaignId");
    const bucket = this.tenants.get(tenantId)?.get(campaignId);

    if (bucket === undefined) {
      return {
        tenantId,
        campaignId,
        configured: false,
        config: null,
        metrics: {
          queued: 0,
          flushed: 0,
          retried: 0,
          deadLettered: 0,
          peakDepth: 0,
          deduplicated: 0,
          rateLimited: 0,
          currentDepth: 0,
          retryQueueDepth: 0,
          deadLetterDepth: 0,
        },
        recentReceipts: [],
      };
    }

    return {
      tenantId,
      campaignId,
      configured: true,
      config: bucket.config,
      metrics: snapshotMetrics(bucket),
      recentReceipts: buildRecentReceipts(bucket),
    };
  }

  private getOrCreateTenantMap(tenantId: string): Map<string, CampaignBucket> {
    const existing = this.tenants.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const created = new Map<string, CampaignBucket>();
    this.tenants.set(tenantId, created);
    return created;
  }

  private getOrCreateDefaultBucket(tenantId: string, campaignId: string, nowMs: number): CampaignBucket {
    const existing = this.tenants.get(tenantId)?.get(campaignId);
    if (existing !== undefined) {
      return existing;
    }
    this.configureCampaign({ tenantId, campaignId, nowMs });
    return this.requireBucket(tenantId, campaignId);
  }

  private requireBucket(tenantId: string, campaignId: string): CampaignBucket {
    const bucket = this.tenants.get(tenantId)?.get(campaignId);
    if (bucket === undefined) {
      throw new SpikeBufferError(
        "CAMPAIGN_NOT_FOUND",
        `Campaign buffer not found for tenant ${tenantId} and campaign ${campaignId}`,
        404
      );
    }
    return bucket;
  }

  private async executeBatchUpsert(
    tenantId: string,
    campaignId: string,
    batch: readonly BufferedSubmission[],
    input: FlushBatchInput
  ): Promise<BatchUpsertOutcome> {
    if (input.simulateFailure) {
      const reason = input.failureReason ?? "simulated_postgres_upsert_failure";
      return {
        upsertedIds: [],
        failedItems: batch.map((item) => ({ submissionId: item.id, reason })),
      };
    }

    try {
      return await this.upsertAdapter(tenantId, campaignId, batch);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "batch_upsert_error";
      return {
        upsertedIds: [],
        failedItems: batch.map((item) => ({ submissionId: item.id, reason })),
      };
    }
  }

  private applyFlushOutcome(
    bucket: CampaignBucket,
    batch: readonly BufferedSubmission[],
    outcome: BatchUpsertOutcome,
    nowMs: number
  ): FlushBatchResult {
    const upsertedSet = new Set(outcome.upsertedIds);
    const failureMap = new Map<string, string>();
    for (const failure of outcome.failedItems ?? []) {
      failureMap.set(failure.submissionId, failure.reason);
    }

    const flushedIds: string[] = [];
    const retriedIds: string[] = [];
    const deadLetteredIds: string[] = [];

    for (const item of batch) {
      const failureReason = failureMap.get(item.id);
      if (failureReason !== undefined || !upsertedSet.has(item.id)) {
        handleFailedSubmission(
          bucket,
          item,
          failureReason ?? "upsert_not_confirmed",
          nowMs,
          retriedIds,
          deadLetteredIds
        );
        continue;
      }

      const updated: BufferedSubmission = {
        ...item,
        status: "flushed",
        updatedAtMs: nowMs,
      };
      recordSubmissionUpdate(bucket, updated);
      bucket.metrics.flushed += 1;
      flushedIds.push(updated.id);
    }

    return {
      tenantId: bucket.config.tenantId,
      campaignId: bucket.config.campaignId,
      attempted: batch.length,
      flushed: flushedIds.length,
      retried: retriedIds.length,
      deadLettered: deadLetteredIds.length,
      remainingQueueDepth: bucket.queue.length,
      flushedIds,
      retriedIds,
      deadLetteredIds,
    };
  }

  private drainRetrySource(
    bucket: CampaignBucket,
    source: BufferedSubmission[],
    resetAttempts: boolean,
    nowMs: number,
    requeuedIds: string[]
  ): void {
    const remaining: BufferedSubmission[] = [];
    for (const item of source) {
      if (bucket.queue.length >= bucket.config.maxQueueDepth) {
        remaining.push(item);
        continue;
      }
      const updated: BufferedSubmission = {
        ...item,
        attempts: resetAttempts ? 0 : item.attempts,
        status: "queued",
        updatedAtMs: nowMs,
      };
      bucket.queue.push(updated);
      recordSubmissionUpdate(bucket, updated);
      requeuedIds.push(updated.id);
    }
    source.splice(0, source.length, ...remaining);
  }
}

let defaultServiceInstance: EventQrSpikeBufferService | null = null;

export function createEventQrSpikeBufferService(
  upsertAdapter?: BatchUpsertAdapter
): EventQrSpikeBufferService {
  return new EventQrSpikeBufferService(upsertAdapter);
}

export function getDefaultEventQrSpikeBufferService(): EventQrSpikeBufferService {
  if (defaultServiceInstance === null) {
    defaultServiceInstance = new EventQrSpikeBufferService();
  }
  return defaultServiceInstance;
}

export function resetDefaultEventQrSpikeBufferService(): void {
  defaultServiceInstance = null;
}
