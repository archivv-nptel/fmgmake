export const SPIKE_BUFFER_STATUSES = ["queued", "flushed", "retrying", "dead_lettered"] as const;

export type SpikeBufferStatus = (typeof SPIKE_BUFFER_STATUSES)[number];

export const RATE_LIMIT_ALGORITHMS = ["token_bucket", "sliding_window"] as const;

export type RateLimitAlgorithm = (typeof RATE_LIMIT_ALGORITHMS)[number];

export const DEFAULT_BUFFER_CONFIG = {
  maxQueueDepth: 100_000,
  batchSize: 500,
  rateLimitPerSecond: 20_000,
  burstCapacity: 20_000,
  windowMs: 1_000,
  algorithm: "token_bucket" as RateLimitAlgorithm,
  maxRetries: 3,
} as const;

export interface CampaignBufferConfig {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly maxQueueDepth: number;
  readonly batchSize: number;
  readonly rateLimitPerSecond: number;
  readonly burstCapacity: number;
  readonly windowMs: number;
  readonly algorithm: RateLimitAlgorithm;
  readonly maxRetries: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface ConfigureCampaignInput {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly maxQueueDepth?: number;
  readonly batchSize?: number;
  readonly rateLimitPerSecond?: number;
  readonly burstCapacity?: number;
  readonly windowMs?: number;
  readonly algorithm?: RateLimitAlgorithm;
  readonly maxRetries?: number;
  readonly nowMs?: number;
}

export interface QrSubmissionInput {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly idempotencyKey: string;
  readonly qrCodeId: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly submittedAtMs?: number;
}

export interface BufferedSubmission {
  readonly id: string;
  readonly tenantId: string;
  readonly campaignId: string;
  readonly idempotencyKey: string;
  readonly qrCodeId: string;
  readonly receiptToken: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly status: SpikeBufferStatus;
  readonly attempts: number;
  readonly enqueuedAtMs: number;
  readonly updatedAtMs: number;
  readonly lastError?: string;
}

export interface EnqueueReceipt {
  readonly accepted: boolean;
  readonly deduplicated: boolean;
  readonly rateLimited: boolean;
  readonly queueFull: boolean;
  readonly receiptToken: string;
  readonly submissionId: string;
  readonly status: SpikeBufferStatus | "rejected";
  readonly queueDepth: number;
  readonly retryAfterMs: number;
  readonly issuedAtMs: number;
}

export interface BatchUpsertFailure {
  readonly submissionId: string;
  readonly reason: string;
}

export interface BatchUpsertOutcome {
  readonly upsertedIds: readonly string[];
  readonly failedItems?: readonly BatchUpsertFailure[];
}

export type BatchUpsertAdapter = (
  tenantId: string,
  campaignId: string,
  batch: readonly BufferedSubmission[]
) => Promise<BatchUpsertOutcome> | BatchUpsertOutcome;

export interface FlushBatchInput {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly maxBatchSize?: number;
  readonly nowMs?: number;
  readonly simulateFailure?: boolean;
  readonly failureReason?: string;
}

export interface FlushBatchResult {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly attempted: number;
  readonly flushed: number;
  readonly retried: number;
  readonly deadLettered: number;
  readonly remainingQueueDepth: number;
  readonly flushedIds: readonly string[];
  readonly retriedIds: readonly string[];
  readonly deadLetteredIds: readonly string[];
}

export interface RetryFailedInput {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly includeDeadLetter?: boolean;
  readonly nowMs?: number;
}

export interface RetryFailedResult {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly requeuedCount: number;
  readonly requeuedIds: readonly string[];
  readonly queueDepth: number;
}

export interface BufferMetrics {
  readonly queued: number;
  readonly flushed: number;
  readonly retried: number;
  readonly deadLettered: number;
  readonly peakDepth: number;
  readonly deduplicated: number;
  readonly rateLimited: number;
  readonly currentDepth: number;
  readonly retryQueueDepth: number;
  readonly deadLetterDepth: number;
}

export interface ReceiptSummary {
  readonly submissionId: string;
  readonly receiptToken: string;
  readonly status: SpikeBufferStatus;
}

export interface CampaignQueueStatus {
  readonly tenantId: string;
  readonly campaignId: string;
  readonly configured: boolean;
  readonly config: CampaignBufferConfig | null;
  readonly metrics: BufferMetrics;
  readonly recentReceipts: readonly ReceiptSummary[];
}

export const SPIKE_BUFFER_ERROR_CODES = ["INVALID_INPUT", "CAMPAIGN_NOT_FOUND"] as const;

export type SpikeBufferErrorCode = (typeof SPIKE_BUFFER_ERROR_CODES)[number];
