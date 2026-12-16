import { NextRequest, NextResponse } from "next/server";
import { checkAuthzedHealth, isAuthzedEnabled } from "@/lib/authzed";
import { AiConversationalProbingAdapter } from "../../../../../../../core/ai/ai_conversational_survey_probing_adapter";
import {
  type F03HealthResponse,
  F03_CLOUDEVENT_TYPE,
  F03_CONTRACT_VERSION,
  F03_ENTITY_NAME,
  F03_FALLBACK_BUDGET_MS,
  F03_FEATURE_ID,
  F03_PROPAGATION_P95_BUDGET_MS,
  F03_RECONNECT_CATCHUP_BUDGET_MS,
  F03_REUSE_ENTITY,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OpenMlsDowngradeError,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
  sha256Hex,
} from "../../../../../../../core/ai/ai_conversational_survey_probing_schema";
import {
  AiConversationalSurveyProbingService,
  ChecksumMismatchError,
  IdempotencyConflictError,
  type ProbingSyncResult,
  SchemaValidationError,
  SessionNotFoundError,
  TenantIsolationError,
} from "../../../../../../../core/ai/ai_conversational_survey_probing_service";

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,256}$/;
const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;

const INSPECTED_HEADERS = [
  "authorization",
  "x-api-key",
  "x-authenticated-tenant-id",
  "x-tenant-id",
  "idempotency-key",
  "x-correlation-id",
] as const;

type AuthResult =
  | { readonly ok: true; readonly tenantId: string; readonly correlationId: string }
  | {
      readonly ok: false;
      readonly status: 400 | 401 | 403;
      readonly correlationId: string;
      readonly envelope: Ses2ErrorEnvelope;
    };

let sharedService: AiConversationalSurveyProbingService | null = null;

export function getProbingService(): AiConversationalSurveyProbingService {
  sharedService ??= new AiConversationalSurveyProbingService({
    adapter: new AiConversationalProbingAdapter(),
  });
  return sharedService;
}

export function setProbingServiceForTesting(service: AiConversationalSurveyProbingService | null): void {
  sharedService = service;
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function buildCorrelationId(request: NextRequest): string {
  const header = request.headers.get("x-correlation-id")?.trim();
  if (header && header.length <= 128 && !hasControlCharacters(header)) {
    return header;
  }
  const seed = `${Date.now()}:${Math.random()}`;
  return `corr_f03_${sha256Hex(seed).slice(0, 16)}`;
}

function makeSes2Error(params: {
  readonly code: string;
  readonly message: string;
  readonly correlationId: string;
  readonly retryable: boolean;
  readonly degradedFallbackAvailable?: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}): Ses2ErrorEnvelope {
  return {
    error: {
      code: params.code,
      message: params.message,
      featureId: F03_FEATURE_ID,
      contractVersion: F03_CONTRACT_VERSION,
      correlationId: params.correlationId,
      retryable: params.retryable,
      degradedFallbackAvailable: params.degradedFallbackAvailable ?? true,
      details: params.details,
    },
  };
}

function parseTenantFromBearer(authHeader: string): string | null {
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = trimmed.slice(7).trim();
  if (token.startsWith("tenant:")) {
    const candidate = token.slice(7).trim();
    return TENANT_ID_PATTERN.test(candidate) ? candidate : null;
  }
  if (token.startsWith("fmg_tenant_")) {
    const rest = token.slice("fmg_tenant_".length);
    const dotIdx = rest.indexOf(".");
    if (dotIdx > 0 && rest.length - dotIdx - 1 >= 4) {
      const candidate = rest.slice(0, dotIdx);
      return TENANT_ID_PATTERN.test(candidate) ? candidate : null;
    }
  }
  return null;
}

function extractTenantFromCredentials(request: NextRequest): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== null) {
    const fromBearer = parseTenantFromBearer(authHeader);
    if (fromBearer !== null) {
      return fromBearer;
    }
  }
  const apiKey = request.headers.get("x-api-key")?.trim();
  if (apiKey !== undefined && apiKey.startsWith("fmg_tenant_")) {
    const fromKey = parseTenantFromBearer(`Bearer ${apiKey}`);
    if (fromKey !== null) {
      return fromKey;
    }
  }
  const gatewayTenant = request.headers.get("x-authenticated-tenant-id")?.trim();
  if (gatewayTenant !== undefined && TENANT_ID_PATTERN.test(gatewayTenant)) {
    return gatewayTenant;
  }
  return null;
}

function authenticateTenant(request: NextRequest): AuthResult {
  const correlationId = buildCorrelationId(request);
  for (const name of INSPECTED_HEADERS) {
    const val = request.headers.get(name);
    if (val !== null && hasControlCharacters(val)) {
      return {
        ok: false,
        status: 400,
        correlationId,
        envelope: makeSes2Error({
          code: "INVALID_HEADER_CONTROL_CHARS",
          message: `Header "${name}" contains disallowed control characters`,
          correlationId,
          retryable: false,
        }),
      };
    }
  }

  const authenticatedTenant = extractTenantFromCredentials(request);
  if (!authenticatedTenant) {
    return {
      ok: false,
      status: 401,
      correlationId,
      envelope: makeSes2Error({
        code: "UNAUTHORIZED_TENANT",
        message: "Missing or invalid tenant credentials",
        correlationId,
        retryable: false,
      }),
    };
  }

  const requestedTenantHeader = request.headers.get("x-tenant-id")?.trim();
  if (requestedTenantHeader && requestedTenantHeader !== authenticatedTenant) {
    return {
      ok: false,
      status: 403,
      correlationId,
      envelope: makeSes2Error({
        code: "IDOR_TENANT_MISMATCH",
        message: "Cross-tenant access denied: x-tenant-id does not match authenticated tenant",
        correlationId,
        retryable: false,
      }),
    };
  }

  return { ok: true, tenantId: authenticatedTenant, correlationId };
}

function buildStandardHeaders(correlationId: string, extra?: Record<string, string>): Headers {
  const headers = new Headers({
    "x-correlation-id": correlationId,
    "x-fmgmake-feature-id": F03_FEATURE_ID,
    "x-fmgmake-contract-version": F03_CONTRACT_VERSION,
    "x-fmgmake-own19": OWN19_CONTRACT_ID,
    "cache-control": "no-store",
  });
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers.set(k, v);
    }
  }
  return headers;
}

async function handleHealthRequest(correlationId: string): Promise<NextResponse> {
  const authzedEnabled = isAuthzedEnabled();
  let authzedStatus: "healthy" | "disabled" | "unhealthy" = authzedEnabled ? "healthy" : "disabled";
  if (authzedEnabled) {
    try {
      const health = await checkAuthzedHealth();
      authzedStatus = health.status;
    } catch {
      authzedStatus = "unhealthy";
    }
  }
  const circuitState = getProbingService().getPoolCircuitState();
  const payload: F03HealthResponse = {
    status: circuitState === "OPEN" || authzedStatus === "unhealthy" ? "degraded" : "healthy",
    featureId: F03_FEATURE_ID,
    contractVersion: F03_CONTRACT_VERSION,
    entityName: F03_ENTITY_NAME,
    cloudEventType: F03_CLOUDEVENT_TYPE,
    own19: {
      contractId: OWN19_CONTRACT_ID,
      owner: OWN19_OWNER,
      frozenMilestone: OWN19_FROZEN_MILESTONE,
      reuseEntity: F03_REUSE_ENTITY,
    },
    authzed: {
      enabled: authzedEnabled,
      status: authzedStatus,
    },
    poolCircuitState: circuitState,
    slaBudgetsMs: {
      propagationP95: F03_PROPAGATION_P95_BUDGET_MS,
      reconnectCatchUp: F03_RECONNECT_CATCHUP_BUDGET_MS,
      ses2Fallback: F03_FALLBACK_BUDGET_MS,
    },
    readCacheTtlMs: SES1_READ_CACHE_TTL_MS,
  };
  return NextResponse.json(payload, {
    status: 200,
    headers: buildStandardHeaders(correlationId),
  });
}

function parseSinceLamportClock(raw: string | null): number | undefined | "invalid" {
  if (raw === null) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : "invalid";
}

function handleGetError(err: unknown, correlationId: string): NextResponse {
  if (err instanceof SessionNotFoundError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 404, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof TenantIsolationError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 403, headers: buildStandardHeaders(correlationId) }
    );
  }
  return NextResponse.json(
    makeSes2Error({
      code: "INTERNAL_ERROR",
      message: "Unexpected error during reconnect snapshot catch-up",
      correlationId,
      retryable: true,
    }),
    { status: 500, headers: buildStandardHeaders(correlationId) }
  );
}

export async function handleGet(request: NextRequest): Promise<NextResponse> {
  const correlationId = buildCorrelationId(request);
  const url = new URL(request.url);
  if (url.searchParams.get("mode") === "health") {
    return handleHealthRequest(correlationId);
  }

  const auth = authenticateTenant(request);
  if (!auth.ok) {
    return NextResponse.json(auth.envelope, {
      status: auth.status,
      headers: buildStandardHeaders(auth.correlationId),
    });
  }

  const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_SESSION_ID",
        message: "Query parameter sessionId is required and must match safe identifier format",
        correlationId: auth.correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(auth.correlationId) }
    );
  }

  const sinceClock = parseSinceLamportClock(url.searchParams.get("sinceLamportClock"));
  if (sinceClock === "invalid") {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_LAMPORT_CLOCK",
        message: "sinceLamportClock must be a non-negative integer",
        correlationId: auth.correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(auth.correlationId) }
    );
  }

  try {
    const catchUp = getProbingService().getReconnectCatchUp({
      tenantId: auth.tenantId,
      sessionId,
      sinceLamportClock: sinceClock,
    });
    return NextResponse.json(catchUp, {
      status: 200,
      headers: buildStandardHeaders(auth.correlationId),
    });
  } catch (err) {
    return handleGetError(err, auth.correlationId);
  }
}

function formatPostResponse(
  result: ProbingSyncResult,
  acceptHeader: string,
  correlationId: string
): NextResponse | Response {
  const accept = acceptHeader.toLowerCase();
  const extraHeaders: Record<string, string> = {
    "x-idempotent-replay": String(result.idempotentReplay),
    "x-audit-checksum": result.auditChecksum,
    "x-degraded-fallback": String(result.degradedFallback),
  };

  if (accept.includes("text/event-stream")) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of result.progressFrames) {
          controller.enqueue(
            encoder.encode(`event: ${frame.stage.toLowerCase()}\ndata: ${JSON.stringify(frame)}\n\n`)
          );
        }
        controller.enqueue(encoder.encode(`event: result\ndata: ${JSON.stringify(result)}\n\n`));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: buildStandardHeaders(correlationId, {
        ...extraHeaders,
        "content-type": "text/event-stream; charset=utf-8",
      }),
    });
  }

  if (accept.includes("application/x-ndjson")) {
    const encoder = new TextEncoder();
    const lines = [
      ...result.progressFrames.map((frame) => JSON.stringify({ kind: "progress", frame })),
      JSON.stringify({ kind: "result", result }),
    ].join("\n");
    return new Response(encoder.encode(`${lines}\n`), {
      status: 200,
      headers: buildStandardHeaders(correlationId, {
        ...extraHeaders,
        "content-type": "application/x-ndjson; charset=utf-8",
      }),
    });
  }

  if (accept.includes("application/octet-stream")) {
    const binaryBytes = Buffer.from(result.wsBinaryFrameBase64, "base64");
    return new Response(binaryBytes, {
      status: 200,
      headers: buildStandardHeaders(correlationId, {
        ...extraHeaders,
        "content-type": "application/octet-stream",
      }),
    });
  }

  return NextResponse.json(result, {
    status: result.idempotentReplay ? 200 : 201,
    headers: buildStandardHeaders(correlationId, extraHeaders),
  });
}

function handlePostError(err: unknown, correlationId: string): NextResponse {
  if (err instanceof SchemaValidationError) {
    return NextResponse.json(
      makeSes2Error({
        code: err.code,
        message: err.message,
        correlationId,
        retryable: false,
        details: { issues: err.issues },
      }),
      { status: 422, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof OpenMlsDowngradeError) {
    return NextResponse.json(
      makeSes2Error({
        code: err.code,
        message: err.message,
        correlationId,
        retryable: false,
        details: { receivedSuite: err.receivedSuite },
      }),
      { status: 403, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof IdempotencyConflictError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 409, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof TenantIsolationError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 403, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof ChecksumMismatchError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 500, headers: buildStandardHeaders(correlationId) }
    );
  }
  return NextResponse.json(
    makeSes2Error({
      code: "INTERNAL_ERROR",
      message: "Unexpected error during AI conversational survey probing sync",
      correlationId,
      retryable: true,
    }),
    { status: 500, headers: buildStandardHeaders(correlationId) }
  );
}

export async function handlePost(request: NextRequest): Promise<NextResponse | Response> {
  const auth = authenticateTenant(request);
  if (!auth.ok) {
    return NextResponse.json(auth.envelope, {
      status: auth.status,
      headers: buildStandardHeaders(auth.correlationId),
    });
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return NextResponse.json(
      makeSes2Error({
        code: "MISSING_OR_INVALID_IDEMPOTENCY_KEY",
        message: "Header Idempotency-Key is required and must be 1-256 safe ASCII characters",
        correlationId: auth.correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(auth.correlationId) }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_JSON_BODY",
        message: "Request body must be valid JSON",
        correlationId: auth.correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(auth.correlationId) }
    );
  }

  try {
    const result = await getProbingService().executeProbingSync({
      tenantId: auth.tenantId,
      idempotencyKey,
      correlationId: auth.correlationId,
      rawPayload: body,
    });
    return formatPostResponse(result, request.headers.get("accept") ?? "", auth.correlationId);
  } catch (err) {
    return handlePostError(err, auth.correlationId);
  }
}
