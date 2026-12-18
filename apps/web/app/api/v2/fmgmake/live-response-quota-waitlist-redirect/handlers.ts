import {
  type OverflowMode,
  QuotaWaitlistError,
  ResponseQuotaWaitlistService,
  type SegmentQuotaConfig,
} from "../../../../../../../core/response-quota-waitlist";

let activeService = new ResponseQuotaWaitlistService();

export function resetResponseQuotaWaitlistService(): void {
  activeService = new ResponseQuotaWaitlistService();
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTenantId(request: Request): string | null {
  const raw = request.headers.get("x-tenant-id");
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readRequiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be a string`);
  }
  return value.trim();
}

function readRequiredNonNegativeInt(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be a non-negative integer`);
  }
  return value;
}

function readOptionalBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be a boolean`);
  }
  return value;
}

function readOverflowMode(body: Record<string, unknown>): OverflowMode {
  const value = body["overflowMode"];
  if (value === "waitlist" || value === "redirect") {
    return value;
  }
  throw new QuotaWaitlistError("INVALID_INPUT", 400, "overflowMode must be either waitlist or redirect");
}

function parseSegmentItem(item: unknown, index: number): SegmentQuotaConfig {
  if (!isRecord(item)) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `segments[${String(index)}] must be an object`);
  }
  const segmentKey = readRequiredString(item, "segmentKey");
  const limit = readRequiredNonNegativeInt(item, "limit");
  const fallbackRedirectUrl = readOptionalString(item, "fallbackRedirectUrl");
  return { segmentKey, limit, fallbackRedirectUrl };
}

function readOptionalSegments(body: Record<string, unknown>): readonly SegmentQuotaConfig[] | undefined {
  const raw = body["segments"];
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, "segments must be an array");
  }
  return raw.map((item, index) => parseSegmentItem(item, index));
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof QuotaWaitlistError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
}

function handleConfigureAction(tenantId: string, body: Record<string, unknown>): Response {
  const campaign = activeService.createCampaign(tenantId, {
    campaignId: readRequiredString(body, "campaignId"),
    globalLimit: readRequiredNonNegativeInt(body, "globalLimit"),
    overflowMode: readOverflowMode(body),
    fallbackRedirectUrl: readOptionalString(body, "fallbackRedirectUrl"),
    autoPromoteWaitlist: readOptionalBoolean(body, "autoPromoteWaitlist"),
    segments: readOptionalSegments(body),
  });
  return jsonResponse({ campaign }, 201);
}

function handleReserveAction(tenantId: string, body: Record<string, unknown>): Response {
  const result = activeService.reserveQuota(tenantId, {
    campaignId: readRequiredString(body, "campaignId"),
    submissionKey: readRequiredString(body, "submissionKey"),
    respondentId: readRequiredString(body, "respondentId"),
    segmentKey: readOptionalString(body, "segmentKey"),
  });
  return jsonResponse(result, 200);
}

function handleReleaseAction(tenantId: string, body: Record<string, unknown>): Response {
  const result = activeService.releaseReservation(tenantId, {
    campaignId: readRequiredString(body, "campaignId"),
    submissionKey: readRequiredString(body, "submissionKey"),
    promoteWaitlist: readOptionalBoolean(body, "promoteWaitlist"),
  });
  return jsonResponse(result, 200);
}

function handleWebhooksAction(tenantId: string, body: Record<string, unknown>): Response {
  const campaignId = readRequiredString(body, "campaignId");
  const webhooks = activeService.getEmittedWebhooks(tenantId, campaignId);
  return jsonResponse({ campaignId, webhooks }, 200);
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, "Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, "Request body must be a JSON object");
  }
  return parsed;
}

export async function handleGet(request: Request): Promise<Response> {
  const tenantId = readTenantId(request);
  if (tenantId === null) {
    return jsonResponse({ error: "Missing x-tenant-id header", code: "UNAUTHORIZED" }, 401);
  }

  try {
    const url = new URL(request.url);
    const campaignId = url.searchParams.get("campaignId");
    if (campaignId !== null && campaignId.trim().length > 0) {
      const cleanId = campaignId.trim();
      return jsonResponse(
        {
          campaign: activeService.getCampaign(tenantId, cleanId),
          waitlist: activeService.getWaitlist(tenantId, cleanId),
          webhooks: activeService.getEmittedWebhooks(tenantId, cleanId),
        },
        200
      );
    }
    return jsonResponse({ campaigns: activeService.listCampaigns(tenantId) }, 200);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  const tenantId = readTenantId(request);
  if (tenantId === null) {
    return jsonResponse({ error: "Missing x-tenant-id header", code: "UNAUTHORIZED" }, 401);
  }

  try {
    const body = await parseJsonObject(request);
    const action = readRequiredString(body, "action");
    switch (action) {
      case "configure":
        return handleConfigureAction(tenantId, body);
      case "reserve":
        return handleReserveAction(tenantId, body);
      case "release":
        return handleReleaseAction(tenantId, body);
      case "webhooks":
        return handleWebhooksAction(tenantId, body);
      default:
        throw new QuotaWaitlistError("INVALID_INPUT", 400, `Unsupported action: ${action}`);
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
