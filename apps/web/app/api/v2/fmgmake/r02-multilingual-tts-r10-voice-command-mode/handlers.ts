import {
  ADAPTER_KIND,
  type AudioCodec,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  DB_TABLE_MODEL,
  FEATURE_ID,
  MODULE_DEPENDENCIES,
  MultimodalServiceError,
  MultimodalVoiceService,
  OWNERSHIP_ID,
  OWNER_MODULE,
  type RebacContext,
  type RebacScope,
  type SupportedLocale,
  TTFA_SLA_MS,
  type TtsEngineStatus,
} from "../../../../../../../voice/multimodal/index";

const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  "en-US",
  "hi-IN",
  "es-ES",
  "fr-FR",
  "de-DE",
  "ja-JP",
  "ar-SA",
  "pt-BR",
  "zh-CN",
  "ko-KR",
];

const SUPPORTED_CODECS: readonly AudioCodec[] = ["pcm_16khz", "opus_24khz", "opus_48khz"];

const VALID_SCOPES: readonly RebacScope[] = [
  "audio:tts:synthesize",
  "audio:voice:command",
  "audio:vad:classify",
  "audio:session:read",
  "audio:session:manage",
];

const DEFAULT_SCOPES: readonly RebacScope[] = [...VALID_SCOPES];

let sharedService = new MultimodalVoiceService();

export function getMultimodalService(): MultimodalVoiceService {
  return sharedService;
}

export function resetMultimodalService(service?: MultimodalVoiceService): MultimodalVoiceService {
  sharedService = service ?? new MultimodalVoiceService();
  return sharedService;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

function readNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function readBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key];
  return typeof val === "boolean" ? val : undefined;
}

function isSupportedLocale(value: string): value is SupportedLocale {
  for (const locale of SUPPORTED_LOCALES) {
    if (locale === value) {
      return true;
    }
  }
  return false;
}

function isAudioCodec(value: string): value is AudioCodec {
  for (const codec of SUPPORTED_CODECS) {
    if (codec === value) {
      return true;
    }
  }
  return false;
}

function isRebacScope(value: string): value is RebacScope {
  for (const scope of VALID_SCOPES) {
    if (scope === value) {
      return true;
    }
  }
  return false;
}

function isEngineStatus(value: string): value is TtsEngineStatus {
  return value === "healthy" || value === "degraded";
}

function parseLocale(raw: string | undefined): SupportedLocale {
  if (!raw) {
    return "en-US";
  }
  if (!isSupportedLocale(raw)) {
    throw new MultimodalServiceError("INVALID_INPUT", `Unsupported locale: ${raw}`, 400);
  }
  return raw;
}

function parseCodec(raw: string | undefined): AudioCodec {
  if (!raw) {
    return "opus_24khz";
  }
  if (!isAudioCodec(raw)) {
    throw new MultimodalServiceError("INVALID_INPUT", `Unsupported audio codec: ${raw}`, 400);
  }
  return raw;
}

function parseScopesHeader(headerValue: string | null): readonly RebacScope[] {
  if (!headerValue) {
    return DEFAULT_SCOPES;
  }
  const scopes: RebacScope[] = [];
  for (const rawPart of headerValue.split(",")) {
    const trimmed = rawPart.trim();
    if (isRebacScope(trimmed)) {
      scopes.push(trimmed);
    }
  }
  return scopes;
}

function extractRebacContext(request: Request): RebacContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (!tenantId) {
    throw new MultimodalServiceError("INVALID_INPUT", "Missing required header: x-tenant-id", 400);
  }
  const actorId = request.headers.get("x-actor-id")?.trim() || "system-actor";
  const scopes = parseScopesHeader(request.headers.get("x-rebac-scopes"));
  return { tenantId, actorId, scopes };
}

function handleError(error: unknown): Response {
  if (error instanceof MultimodalServiceError) {
    return jsonResponse({ error: error.code, message: error.message }, error.statusCode);
  }
  return jsonResponse({ error: "INTERNAL_ERROR", message: "Unexpected multimodal adapter error" }, 500);
}

function handleCreateSession(ctx: RebacContext, payload: Record<string, unknown>): Response {
  const locale = parseLocale(readString(payload, "locale"));
  const codec = parseCodec(readString(payload, "codec"));
  const voiceId = readString(payload, "voiceId");
  const session = sharedService.createSession(ctx, locale, codec, voiceId);
  return jsonResponse({ session }, 201);
}

function handleSynthesize(ctx: RebacContext, payload: Record<string, unknown>): Response {
  const text = readString(payload, "text") ?? "";
  const locale = parseLocale(readString(payload, "locale"));
  const codec = parseCodec(readString(payload, "codec"));
  const result = sharedService.synthesize(ctx, {
    sessionId: readString(payload, "sessionId"),
    text,
    locale,
    voiceId: readString(payload, "voiceId"),
    codec,
    speakingRate: readNumber(payload, "speakingRate"),
    simulatedTtfaMs: readNumber(payload, "simulatedTtfaMs"),
  });
  return jsonResponse({ synthesis: result }, 200);
}

function handleClassifyVad(ctx: RebacContext, payload: Record<string, unknown>): Response {
  const sessionId = readString(payload, "sessionId") ?? "";
  if (!sessionId) {
    throw new MultimodalServiceError("INVALID_INPUT", "VAD classification requires sessionId", 400);
  }
  const result = sharedService.classifyVadFrame(ctx, sessionId, {
    frameIndex: readNumber(payload, "frameIndex") ?? 0,
    speechProbability: readNumber(payload, "speechProbability") ?? 0,
    rmsDb: readNumber(payload, "rmsDb") ?? -60,
    frameDurationMs: readNumber(payload, "frameDurationMs") ?? 30,
    trailingSilenceMs: readNumber(payload, "trailingSilenceMs") ?? 0,
  });
  return jsonResponse({ vad: result }, 200);
}

function handleRouteCommand(ctx: RebacContext, payload: Record<string, unknown>): Response {
  const sessionId = readString(payload, "sessionId") ?? "";
  const transcript = readString(payload, "transcript") ?? "";
  if (!sessionId) {
    throw new MultimodalServiceError("INVALID_INPUT", "Voice command routing requires sessionId", 400);
  }
  const locale = parseLocale(readString(payload, "locale"));
  const routed = sharedService.routeVoiceCommand(ctx, {
    sessionId,
    transcript,
    locale,
    vadEndpointConfirmed: readBoolean(payload, "vadEndpointConfirmed"),
  });
  return jsonResponse({ command: routed }, 200);
}

function handleSetEngineStatus(ctx: RebacContext, payload: Record<string, unknown>): Response {
  if (!ctx.scopes.includes("audio:session:manage")) {
    throw new MultimodalServiceError(
      "FORBIDDEN_SCOPE",
      "[SES-1] Missing required ReBAC scope: audio:session:manage",
      403
    );
  }
  const rawStatus = readString(payload, "engineStatus") ?? "";
  if (!isEngineStatus(rawStatus)) {
    throw new MultimodalServiceError("INVALID_INPUT", "engineStatus must be 'healthy' or 'degraded'", 400);
  }
  sharedService.setEngineStatus(rawStatus);
  return jsonResponse({ engineStatus: sharedService.getEngineStatus() }, 200);
}

function dispatchPostAction(action: string, ctx: RebacContext, payload: Record<string, unknown>): Response {
  if (action === "create_session") {
    return handleCreateSession(ctx, payload);
  }
  if (action === "synthesize") {
    return handleSynthesize(ctx, payload);
  }
  if (action === "classify_vad") {
    return handleClassifyVad(ctx, payload);
  }
  if (action === "route_command") {
    return handleRouteCommand(ctx, payload);
  }
  if (action === "set_engine_status") {
    return handleSetEngineStatus(ctx, payload);
  }
  throw new MultimodalServiceError("INVALID_INPUT", `Unsupported action: ${action}`, 400);
}

export function handleGet(request: Request): Response {
  try {
    const ctx = extractRebacContext(request);
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId");

    if (sessionId) {
      const session = sharedService.getSession(ctx, sessionId);
      return jsonResponse({ session }, 200);
    }

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        ownershipId: OWNERSHIP_ID,
        contractId: CONTRACT_ID,
        adapterKind: ADAPTER_KIND,
        ownerModule: OWNER_MODULE,
        dependencies: MODULE_DEPENDENCIES,
        tableModel: DB_TABLE_MODEL,
        cloudEventType: CLOUD_EVENT_TYPE,
        slaTargetMs: TTFA_SLA_MS,
        engineStatus: sharedService.getEngineStatus(),
        sessions: sharedService.listSessions(ctx),
        sla: sharedService.getSlaSummary(ctx),
        cloudEvents: sharedService.listCloudEvents(ctx),
      },
      200
    );
  } catch (error: unknown) {
    return handleError(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const ctx = extractRebacContext(request);
    const body: unknown = await request.json();
    if (!isRecord(body)) {
      throw new MultimodalServiceError("INVALID_INPUT", "Request body must be a JSON object", 400);
    }
    const action = readString(body, "action") ?? "";
    return dispatchPostAction(action, ctx, body);
  } catch (error: unknown) {
    return handleError(error);
  }
}
