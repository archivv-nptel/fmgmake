import { NextRequest, NextResponse } from "next/server";
import { checkAuthzedHealth, isAuthzedEnabled } from "@/lib/authzed";
import { RealTimeSentimentThemeAdapter } from "../../../../../../../core/real-time/real_time_sentiment_theme_clustering_adapter";
import {
  type F04HealthResponse,
  F04_CLOUDEVENT_TYPE,
  F04_CONTRACT_VERSION,
  F04_DETERMINISTIC_FALLBACK_BUDGET_MS,
  F04_ENTITY_NAME,
  F04_FEATURE_ID,
  F04_INFERENCE_P95_BUDGET_MS,
  F04_REUSE_ENTITY,
  F04_SES2_FALLBACK_BUDGET_MS,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OpenMlsDowngradeError,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
  sha256Hex,
} from "../../../../../../../core/real-time/real_time_sentiment_theme_clustering_schema";
import {
  ChecksumMismatchError,
  IdempotencyConflictError,
  RealTimeSentimentThemeClusteringService,
  SchemaValidationError,
  type SentimentClusteringResult,
  TenantIsolationError,
} from "../../../../../../../core/real-time/real_time_sentiment_theme_clustering_service";

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,256}$/;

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

let sharedService: RealTimeSentimentThemeClusteringService | null = null;

export function getSentimentService(): RealTimeSentimentThemeClusteringService {
  sharedService ??= new RealTimeSentimentThemeClusteringService({
    adapter: new RealTimeSentimentThemeAdapter(),
  });
  return sharedService;
}

export function setSentimentServiceForTesting(service: RealTimeSentimentThemeClusteringService | null): void {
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
  return `corr_f04_${sha256Hex(seed).slice(0, 16)}`;
}

function makeSes2Error(params: {
  readonly code: string;
  readonly message: string;
  readonly correlationId: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}): Ses2ErrorEnvelope {
  return {
    error: {
      code: params.code,
      message: params.message,
      featureId: F04_FEATURE_ID,
      contractVersion: F04_CONTRACT_VERSION,
      correlationId: params.correlationId,
      retryable: params.retryable,
      degradedFallbackAvailable: true,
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

function extractTenant(request: NextRequest): string | null {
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

  const tenantId = extractTenant(request);
  if (!tenantId) {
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

  const requestedTenant = request.headers.get("x-tenant-id")?.trim();
  if (requestedTenant && requestedTenant !== tenantId) {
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

  return { ok: true, tenantId, correlationId };
}

function buildHeaders(correlationId: string, extra?: Record<string, string>): Headers {
  const headers = new Headers({
    "x-correlation-id": correlationId,
    "x-fmgmake-feature-id": F04_FEATURE_ID,
    "x-fmgmake-contract-version": F04_CONTRACT_VERSION,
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

export async function handleGet(request: NextRequest): Promise<NextResponse> {
  const correlationId = buildCorrelationId(request);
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
  const circuitState = getSentimentService().getPoolCircuitState();
  const payload: F04HealthResponse = {
    status: circuitState === "OPEN" || authzedStatus === "unhealthy" ? "degraded" : "healthy",
    featureId: F04_FEATURE_ID,
    contractVersion: F04_CONTRACT_VERSION,
    entityName: F04_ENTITY_NAME,
    cloudEventType: F04_CLOUDEVENT_TYPE,
    own19: {
      contractId: OWN19_CONTRACT_ID,
      owner: OWN19_OWNER,
      frozenMilestone: OWN19_FROZEN_MILESTONE,
      reuseEntity: F04_REUSE_ENTITY,
    },
    authzed: {
      enabled: authzedEnabled,
      status: authzedStatus,
    },
    poolCircuitState: circuitState,
    slaBudgetsMs: {
      structuredInferenceP95: F04_INFERENCE_P95_BUDGET_MS,
      deterministicFallback: F04_DETERMINISTIC_FALLBACK_BUDGET_MS,
      ses2Fallback: F04_SES2_FALLBACK_BUDGET_MS,
    },
    readCacheTtlMs: SES1_READ_CACHE_TTL_MS,
  };
  return NextResponse.json(payload, { status: 200, headers: buildHeaders(correlationId) });
}

function formatResponse(
  result: SentimentClusteringResult,
  acceptHeader: string,
  correlationId: string
): NextResponse | Response {
  const accept = acceptHeader.toLowerCase();
  const extra: Record<string, string> = {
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
      headers: buildHeaders(correlationId, { ...extra, "content-type": "text/event-stream; charset=utf-8" }),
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
      headers: buildHeaders(correlationId, {
        ...extra,
        "content-type": "application/x-ndjson; charset=utf-8",
      }),
    });
  }

  return NextResponse.json(result, {
    status: result.idempotentReplay ? 200 : 201,
    headers: buildHeaders(correlationId, extra),
  });
}

function handleError(err: unknown, correlationId: string): NextResponse {
  if (err instanceof SchemaValidationError) {
    return NextResponse.json(
      makeSes2Error({
        code: err.code,
        message: err.message,
        correlationId,
        retryable: false,
        details: { issues: err.issues },
      }),
      { status: 422, headers: buildHeaders(correlationId) }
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
      { status: 403, headers: buildHeaders(correlationId) }
    );
  }
  if (err instanceof IdempotencyConflictError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 409, headers: buildHeaders(correlationId) }
    );
  }
  if (err instanceof TenantIsolationError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 403, headers: buildHeaders(correlationId) }
    );
  }
  if (err instanceof ChecksumMismatchError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 500, headers: buildHeaders(correlationId) }
    );
  }
  return NextResponse.json(
    makeSes2Error({
      code: "INTERNAL_ERROR",
      message: "Unexpected error during real-time sentiment & theme clustering",
      correlationId,
      retryable: true,
    }),
    { status: 500, headers: buildHeaders(correlationId) }
  );
}

export async function handlePost(request: NextRequest): Promise<NextResponse | Response> {
  const auth = authenticateTenant(request);
  if (!auth.ok) {
    return NextResponse.json(auth.envelope, {
      status: auth.status,
      headers: buildHeaders(auth.correlationId),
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
      { status: 400, headers: buildHeaders(auth.correlationId) }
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
      { status: 400, headers: buildHeaders(auth.correlationId) }
    );
  }

  try {
    const result = await getSentimentService().executeClustering({
      tenantId: auth.tenantId,
      idempotencyKey,
      correlationId: auth.correlationId,
      rawPayload: body,
    });
    return formatResponse(result, request.headers.get("accept") ?? "", auth.correlationId);
  } catch (err) {
    return handleError(err, auth.correlationId);
  }
}
