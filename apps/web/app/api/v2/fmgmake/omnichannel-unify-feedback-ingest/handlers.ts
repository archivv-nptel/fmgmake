import {
  createOmnichannelVocIngestService,
  isVocChannel,
} from "../../../../../../../core/omnichannel-voc-ingest";
import type { RawFeedbackEnvelope, VocChannel } from "../../../../../../../core/omnichannel-voc-ingest";

const service = createOmnichannelVocIngestService();

export function resetOmnichannelVocIngestStore(): void {
  service.clearAll();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveTenantHeader(request: Request): string | null {
  const raw = request.headers.get("x-tenant-id");
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

interface ParsedEnvelopeValidation {
  ok: true;
  envelope: RawFeedbackEnvelope;
}

interface FailedEnvelopeValidation {
  ok: false;
  status: number;
  error: string;
}

function parseEnvelopeItem(
  rawItem: unknown,
  headerTenantId: string,
  index: number
): ParsedEnvelopeValidation | FailedEnvelopeValidation {
  if (!isPlainRecord(rawItem)) {
    return {
      ok: false,
      status: 400,
      error: `items[${index}] must be a JSON object`,
    };
  }

  if (
    typeof rawItem.tenantId === "string" &&
    rawItem.tenantId.trim().length > 0 &&
    rawItem.tenantId.trim() !== headerTenantId
  ) {
    return {
      ok: false,
      status: 403,
      error: "Cross-tenant access denied",
    };
  }

  if (!isVocChannel(rawItem.source)) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported or missing VoC channel at items[${index}]`,
    };
  }

  if (!isPlainRecord(rawItem.payload)) {
    return {
      ok: false,
      status: 400,
      error: `items[${index}].payload must be a JSON object`,
    };
  }

  const envelope: RawFeedbackEnvelope = {
    source: rawItem.source,
    payload: rawItem.payload,
  };
  if (typeof rawItem.connectorId === "string" && rawItem.connectorId.trim().length > 0) {
    envelope.connectorId = rawItem.connectorId.trim();
  }
  if (typeof rawItem.receivedAt === "string" && rawItem.receivedAt.trim().length > 0) {
    envelope.receivedAt = rawItem.receivedAt.trim();
  }

  return { ok: true, envelope };
}

export function handleGetOmnichannelVocIngest(request: Request): Response {
  const tenantId = resolveTenantHeader(request);
  if (!tenantId) {
    return jsonResponse({ error: "Missing required x-tenant-id header" }, 401);
  }

  const url = new URL(request.url);
  const requestedTenant = url.searchParams.get("tenantId")?.trim();
  if (requestedTenant && requestedTenant !== tenantId) {
    return jsonResponse({ error: "Cross-tenant access denied" }, 403);
  }

  const sourceParam = url.searchParams.get("source")?.trim();
  let sourceFilter: VocChannel | undefined;
  if (sourceParam && sourceParam.length > 0) {
    if (!isVocChannel(sourceParam)) {
      return jsonResponse({ error: `Unsupported VoC channel: ${sourceParam}` }, 400);
    }
    sourceFilter = sourceParam;
  }

  const onlySchemaDrift = url.searchParams.get("onlySchemaDrift") === "true";

  const minPriorityParam = url.searchParams.get("minPriorityScore")?.trim();
  let minPriorityScore: number | undefined;
  if (minPriorityParam && minPriorityParam.length > 0) {
    const parsed = Number.parseFloat(minPriorityParam);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      return jsonResponse({ error: "minPriorityScore must be a number between 0 and 100" }, 400);
    }
    minPriorityScore = parsed;
  }

  const records = service.listRecords({
    tenantId,
    source: sourceFilter,
    onlySchemaDrift,
    minPriorityScore,
  });
  const channelSummary = service.getChannelSummary(tenantId);
  const includeAudit = url.searchParams.get("includeAudit") !== "false";
  const auditLog = includeAudit ? service.getAuditLog(tenantId, sourceFilter) : [];

  return jsonResponse(
    {
      tenantId,
      totalRecords: records.length,
      records,
      channelSummary,
      auditLog,
    },
    200
  );
}

export async function handlePostOmnichannelVocIngest(request: Request): Promise<Response> {
  const tenantId = resolveTenantHeader(request);
  if (!tenantId) {
    return jsonResponse({ error: "Missing required x-tenant-id header" }, 401);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON request body" }, 400);
  }

  if (!isPlainRecord(parsedBody)) {
    return jsonResponse({ error: "Request body must be a JSON object" }, 400);
  }

  if (
    typeof parsedBody.tenantId === "string" &&
    parsedBody.tenantId.trim().length > 0 &&
    parsedBody.tenantId.trim() !== tenantId
  ) {
    return jsonResponse({ error: "Cross-tenant access denied" }, 403);
  }

  let rawItems: unknown[] = [];
  if (Array.isArray(parsedBody.items)) {
    rawItems = parsedBody.items;
  } else if (parsedBody.source !== undefined) {
    rawItems = [parsedBody];
  }

  if (rawItems.length === 0) {
    return jsonResponse(
      { error: "Request must include a non-empty items array or a single VoC envelope" },
      400
    );
  }

  const envelopes: RawFeedbackEnvelope[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const validated = parseEnvelopeItem(rawItems[i], tenantId, i);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, validated.status);
    }
    envelopes.push(validated.envelope);
  }

  const result = service.ingestBatch({
    tenantId,
    items: envelopes,
  });

  const status = result.ingestedCount > 0 ? 201 : 200;
  return jsonResponse(result, status);
}
