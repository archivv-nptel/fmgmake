import {
  type ConfigureCampaignInput,
  type EventQrSpikeBufferService,
  type FlushBatchInput,
  type QrSubmissionInput,
  type RateLimitAlgorithm,
  type RetryFailedInput,
  SpikeBufferError,
  getDefaultEventQrSpikeBufferService,
} from "../../../../../../../core/event-qr-spike-buffer";

const SUPPORTED_ACTIONS = [
  "configure_campaign",
  "enqueue_submission",
  "flush_batch",
  "retry_failed",
] as const;

type SpikeBufferAction = (typeof SUPPORTED_ACTIONS)[number];

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SpikeBufferError("INVALID_INPUT", `${key} must be a finite number`, 400);
  }
  return value;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new SpikeBufferError("INVALID_INPUT", `${key} must be a boolean`, 400);
  }
  return value;
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SpikeBufferError("INVALID_INPUT", `${key} must be a non-empty string`, 400);
  }
  return value;
}

function readOptionalAlgorithm(record: Record<string, unknown>): RateLimitAlgorithm | undefined {
  const value = record.algorithm;
  if (value === undefined) {
    return undefined;
  }
  if (value === "token_bucket" || value === "sliding_window") {
    return value;
  }
  throw new SpikeBufferError("INVALID_INPUT", "algorithm must be token_bucket or sliding_window", 400);
}

function parseConfigureInput(body: Record<string, unknown>): ConfigureCampaignInput {
  return {
    tenantId: readRequiredString(body, "tenantId"),
    campaignId: readRequiredString(body, "campaignId"),
    maxQueueDepth: readOptionalNumber(body, "maxQueueDepth"),
    batchSize: readOptionalNumber(body, "batchSize"),
    rateLimitPerSecond: readOptionalNumber(body, "rateLimitPerSecond"),
    burstCapacity: readOptionalNumber(body, "burstCapacity"),
    windowMs: readOptionalNumber(body, "windowMs"),
    algorithm: readOptionalAlgorithm(body),
    maxRetries: readOptionalNumber(body, "maxRetries"),
    nowMs: readOptionalNumber(body, "nowMs"),
  };
}

function parseEnqueueInput(body: Record<string, unknown>): QrSubmissionInput {
  const rawPayload = body.payload;
  const payload = isRecord(rawPayload) ? rawPayload : {};
  return {
    tenantId: readRequiredString(body, "tenantId"),
    campaignId: readRequiredString(body, "campaignId"),
    idempotencyKey: readRequiredString(body, "idempotencyKey"),
    qrCodeId: readRequiredString(body, "qrCodeId"),
    payload,
    submittedAtMs: readOptionalNumber(body, "submittedAtMs"),
  };
}

function parseFlushInput(body: Record<string, unknown>): FlushBatchInput {
  const failureReason = typeof body.failureReason === "string" ? body.failureReason : undefined;
  return {
    tenantId: readRequiredString(body, "tenantId"),
    campaignId: readRequiredString(body, "campaignId"),
    maxBatchSize: readOptionalNumber(body, "maxBatchSize"),
    nowMs: readOptionalNumber(body, "nowMs"),
    simulateFailure: readOptionalBoolean(body, "simulateFailure"),
    failureReason,
  };
}

function parseRetryInput(body: Record<string, unknown>): RetryFailedInput {
  return {
    tenantId: readRequiredString(body, "tenantId"),
    campaignId: readRequiredString(body, "campaignId"),
    includeDeadLetter: readOptionalBoolean(body, "includeDeadLetter"),
    nowMs: readOptionalNumber(body, "nowMs"),
  };
}

function parseAction(body: Record<string, unknown>): SpikeBufferAction {
  const raw = body.action;
  if (typeof raw === "string" && SUPPORTED_ACTIONS.includes(raw as SpikeBufferAction)) {
    return raw as SpikeBufferAction;
  }
  throw new SpikeBufferError(
    "INVALID_INPUT",
    `Unsupported action. Expected one of: ${SUPPORTED_ACTIONS.join(", ")}`,
    400
  );
}

function handleError(error: unknown): Response {
  if (error instanceof SpikeBufferError) {
    return jsonResponse({ ok: false, error: { code: error.code, message: error.message } }, error.statusCode);
  }
  const message = error instanceof Error ? error.message : "Unexpected internal error";
  return jsonResponse({ ok: false, error: { code: "INTERNAL_ERROR", message } }, 500);
}

function enqueueStatusCode(rateLimited: boolean, queueFull: boolean): number {
  if (rateLimited) {
    return 429;
  }
  if (queueFull) {
    return 503;
  }
  return 202;
}

export async function handleGet(
  request: Request,
  service: EventQrSpikeBufferService = getDefaultEventQrSpikeBufferService()
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId") ?? "";
    const campaignId = url.searchParams.get("campaignId") ?? "";
    const status = service.getStatus(tenantId, campaignId);
    return jsonResponse({ ok: true, data: status }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: EventQrSpikeBufferService = getDefaultEventQrSpikeBufferService()
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      { ok: false, error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
      400
    );
  }

  if (!isRecord(rawBody)) {
    return jsonResponse(
      { ok: false, error: { code: "INVALID_INPUT", message: "Request body must be a JSON object" } },
      400
    );
  }

  try {
    const action = parseAction(rawBody);
    if (action === "configure_campaign") {
      const config = service.configureCampaign(parseConfigureInput(rawBody));
      return jsonResponse({ ok: true, action, data: config }, 200);
    }
    if (action === "enqueue_submission") {
      const receipt = service.enqueueSubmission(parseEnqueueInput(rawBody));
      const status = enqueueStatusCode(receipt.rateLimited, receipt.queueFull);
      return jsonResponse({ ok: receipt.accepted, action, data: receipt }, status);
    }
    if (action === "flush_batch") {
      const result = await service.flushBatch(parseFlushInput(rawBody));
      return jsonResponse({ ok: true, action, data: result }, 200);
    }
    const retryResult = service.retryFailed(parseRetryInput(rawBody));
    return jsonResponse({ ok: true, action, data: retryResult }, 200);
  } catch (error) {
    return handleError(error);
  }
}
