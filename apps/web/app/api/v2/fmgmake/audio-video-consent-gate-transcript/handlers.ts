import {
  AvConsentError,
  createAvConsentTranscriptService,
  evaluateTranscodePolicy,
} from "../../../../../../../core/av-consent-transcript";
import type {
  AvConsentTranscriptService,
  IngestClipInput,
  IngestTranscriptInput,
  MediaKind,
  TranscriptSegmentInput,
} from "../../../../../../../core/av-consent-transcript";

const defaultService = createAvConsentTranscriptService();

function jsonResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AvConsentError("VALIDATION_ERROR", `Field "${key}" must be a non-empty string.`, 400);
  }
  return value.trim();
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AvConsentError("VALIDATION_ERROR", `Field "${key}" must be a string.`, 400);
  }
  return value.trim();
}

function readRequiredNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new AvConsentError("VALIDATION_ERROR", `Field "${key}" must be a finite number.`, 400);
  }
  return value;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new AvConsentError("VALIDATION_ERROR", `Field "${key}" must be a finite number.`, 400);
  }
  return value;
}

function readMediaKind(record: Record<string, unknown>): MediaKind {
  const value = record.mediaKind;
  if (value === "audio" || value === "video") {
    return value;
  }
  throw new AvConsentError("VALIDATION_ERROR", 'Field "mediaKind" must be "audio" or "video".', 400);
}

function extractTenantId(request: Request): string {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (tenantId.length === 0) {
    throw new AvConsentError("UNAUTHORIZED", "Missing x-tenant-id header.", 401);
  }
  return tenantId;
}

function assertTenantMatch(headerTenantId: string, bodyTenantId: unknown): void {
  if (typeof bodyTenantId === "string" && bodyTenantId.trim().length > 0) {
    if (bodyTenantId.trim() !== headerTenantId) {
      throw new AvConsentError("FORBIDDEN", "Cross-tenant request is forbidden.", 403);
    }
  }
}

function parseIngestClipInput(body: Record<string, unknown>): IngestClipInput {
  const rawConsent = body.explicitConsentGranted;
  const explicitConsentGranted = typeof rawConsent === "boolean" ? rawConsent : false;
  const rawPolicy = body.consentPolicyVersion;
  const consentPolicyVersion = typeof rawPolicy === "string" ? rawPolicy : "";

  return {
    participantId: readRequiredString(body, "participantId"),
    studyId: readOptionalString(body, "studyId"),
    mediaKind: readMediaKind(body),
    fileName: readRequiredString(body, "fileName"),
    mimeType: readRequiredString(body, "mimeType"),
    fileSizeBytes: readRequiredNumber(body, "fileSizeBytes"),
    durationMs: readRequiredNumber(body, "durationMs"),
    videoHeightPx: readOptionalNumber(body, "videoHeightPx"),
    explicitConsentGranted,
    consentPolicyVersion,
    consentedAt: readOptionalString(body, "consentedAt"),
  };
}

function parseSegment(raw: unknown, index: number): TranscriptSegmentInput {
  if (!isRecord(raw)) {
    throw new AvConsentError("INVALID_TRANSCRIPT", `Segment at index ${index} must be an object.`, 400);
  }
  return {
    startMs: readRequiredNumber(raw, "startMs"),
    endMs: readRequiredNumber(raw, "endMs"),
    text: readRequiredString(raw, "text"),
    speaker: readOptionalString(raw, "speaker"),
    confidence: readOptionalNumber(raw, "confidence"),
  };
}

function parseIngestTranscriptInput(body: Record<string, unknown>): IngestTranscriptInput {
  const rawSegments = body.segments;
  if (!Array.isArray(rawSegments)) {
    throw new AvConsentError("INVALID_TRANSCRIPT", 'Field "segments" must be an array.', 400);
  }
  const segments = rawSegments.map((item, index) => parseSegment(item, index));
  return {
    clipId: readRequiredString(body, "clipId"),
    language: readRequiredString(body, "language"),
    modelVersion: readOptionalString(body, "modelVersion"),
    segments,
  };
}

function handleError(error: unknown): Response {
  if (error instanceof AvConsentError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Internal server error.", code: "INTERNAL_ERROR" }, 500);
}

function handleEvaluateTranscodeAction(body: Record<string, unknown>): Response {
  const recommendation = evaluateTranscodePolicy({
    mediaKind: readMediaKind(body),
    fileSizeBytes: readRequiredNumber(body, "fileSizeBytes"),
    videoHeightPx: readOptionalNumber(body, "videoHeightPx"),
  });
  return jsonResponse({ recommendation }, 200);
}

function handleIngestClipAction(
  service: AvConsentTranscriptService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const clip = service.ingestClip(tenantId, parseIngestClipInput(body));
  return jsonResponse({ clip }, 201);
}

function handleIngestTranscriptAction(
  service: AvConsentTranscriptService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const transcript = service.ingestTranscript(tenantId, parseIngestTranscriptInput(body));
  return jsonResponse({ transcript }, 201);
}

function handleSearchAction(
  service: AvConsentTranscriptService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const results = service.searchTranscripts(tenantId, {
    query: readRequiredString(body, "query"),
    clipId: readOptionalString(body, "clipId"),
    participantId: readOptionalString(body, "participantId"),
    language: readOptionalString(body, "language"),
    limit: readOptionalNumber(body, "limit"),
  });
  return jsonResponse(results, 200);
}

function parsePositiveQueryInt(raw: string | null): number | undefined {
  if (raw === null || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new AvConsentError("VALIDATION_ERROR", 'Query parameter "limit" must be positive.', 400);
  }
  return parsed;
}

export async function handleGet(
  request: Request,
  service: AvConsentTranscriptService = defaultService
): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    const url = new URL(request.url);
    const queryText = url.searchParams.get("q");
    const clipId = url.searchParams.get("clipId")?.trim() || undefined;

    if (queryText !== null) {
      const results = service.searchTranscripts(tenantId, {
        query: queryText,
        clipId,
        participantId: url.searchParams.get("participantId")?.trim() || undefined,
        language: url.searchParams.get("language")?.trim() || undefined,
        limit: parsePositiveQueryInt(url.searchParams.get("limit")),
      });
      return jsonResponse(results, 200);
    }

    if (clipId) {
      const clip = service.getClip(tenantId, clipId);
      const transcript = service.getTranscript(tenantId, clipId);
      return jsonResponse({ clip, transcript: transcript ?? null }, 200);
    }

    const clips = service.listClips(tenantId);
    return jsonResponse({ tenantId, total: clips.length, clips }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: AvConsentTranscriptService = defaultService
): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      throw new AvConsentError("VALIDATION_ERROR", "Request body must be valid JSON.", 400);
    }

    if (!isRecord(parsedBody)) {
      throw new AvConsentError("VALIDATION_ERROR", "Request body must be a JSON object.", 400);
    }

    assertTenantMatch(tenantId, parsedBody.tenantId);
    const action = parsedBody.action;

    switch (action) {
      case "evaluate-transcode":
        return handleEvaluateTranscodeAction(parsedBody);
      case "ingest-clip":
        return handleIngestClipAction(service, tenantId, parsedBody);
      case "ingest-transcript":
        return handleIngestTranscriptAction(service, tenantId, parsedBody);
      case "search-transcripts":
        return handleSearchAction(service, tenantId, parsedBody);
      default:
        throw new AvConsentError("VALIDATION_ERROR", "Unsupported action.", 400);
    }
  } catch (error) {
    return handleError(error);
  }
}
