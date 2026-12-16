import { NextRequest, NextResponse } from "next/server";
import { checkAuthzedHealth, isAuthzedEnabled } from "@/lib/authzed";
import { AmpForEmailFederationAdapter } from "../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_adapter";
import {
  type F06HealthResponse,
  F06_CLOUDEVENT_TYPE,
  F06_COMPLEX_QUERY_P95_BUDGET_MS,
  F06_CONTRACT_VERSION,
  F06_ENTITY_NAME,
  F06_FALLBACK_BUDGET_MS,
  F06_FEATURE_ID,
  F06_MAX_PAGE_LIMIT,
  F06_MEMORY_CEILING_MB,
  F06_REUSE_ENTITY,
  InvalidCursorError,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OpenMlsDowngradeError,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
  sha256Hex,
} from "../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_schema";
import {
  AmpForEmailInteractivePollsService,
  ChecksumMismatchError,
  type FederatedPollQueryResult,
  IdempotencyConflictError,
  QueryNotFoundError,
  SchemaValidationError,
  TenantIsolationError,
} from "../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_service";

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,256}$/;
const QUERY_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;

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

let sharedService: AmpForEmailInteractivePollsService | null = null;

export function getAmpPollService(): AmpForEmailInteractivePollsService {
  sharedService ??= new AmpForEmailInteractivePollsService({
    adapter: new AmpForEmailFederationAdapter(),
  });
  return sharedService;
}

export function setAmpPollServiceForTesting(service: AmpForEmailInteractivePollsService | null): void {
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
  return `corr_f06_${sha256Hex(seed).slice(0, 16)}`;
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
      featureId: F06_FEATURE_ID,
      contractVersion: F06_CONTRACT_VERSION,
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
    "x-fmgmake-feature-id": F06_FEATURE_ID,
    "x-fmgmake-contract-version": F06_CONTRACT_VERSION,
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
  const circuitState = getAmpPollService().getPoolCircuitState();
  const payload: F06HealthResponse = {
    status: circuitState === "OPEN" || authzedStatus === "unhealthy" ? "degraded" : "healthy",
    featureId: F06_FEATURE_ID,
    contractVersion: F06_CONTRACT_VERSION,
    entityName: F06_ENTITY_NAME,
    cloudEventType: F06_CLOUDEVENT_TYPE,
    own19: {
      contractId: OWN19_CONTRACT_ID,
      owner: OWN19_OWNER,
      frozenMilestone: OWN19_FROZEN_MILESTONE,
      reuseEntity: F06_REUSE_ENTITY,
    },
    authzed: {
      enabled: authzedEnabled,
      status: authzedStatus,
    },
    poolCircuitState: circuitState,
    slaBudgets: {
      complexQueryP95Ms: F06_COMPLEX_QUERY_P95_BUDGET_MS,
      ses2FallbackMs: F06_FALLBACK_BUDGET_MS,
      memoryCeilingMb: F06_MEMORY_CEILING_MB,
    },
    readCacheTtlMs: SES1_READ_CACHE_TTL_MS,
  };
  return NextResponse.json(payload, {
    status: 200,
    headers: buildStandardHeaders(correlationId),
  });
}

function parseLimitParam(raw: string | null): number | undefined | "invalid" {
  if (raw === null) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= F06_MAX_PAGE_LIMIT ? parsed : "invalid";
}

function handleGetError(err: unknown, correlationId: string): NextResponse {
  if (err instanceof QueryNotFoundError) {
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
  if (err instanceof InvalidCursorError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 400, headers: buildStandardHeaders(correlationId) }
    );
  }
  return NextResponse.json(
    makeSes2Error({
      code: "INTERNAL_ERROR",
      message: "Unexpected error during AMP-for-Email cursor pagination",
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

  const queryId = url.searchParams.get("queryId")?.trim() ?? "";
  if (!QUERY_ID_PATTERN.test(queryId)) {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_QUERY_ID",
        message: "Query parameter queryId is required and must match safe identifier format",
        correlationId: auth.correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(auth.correlationId) }
    );
  }

  const limit = parseLimitParam(url.searchParams.get("limit"));
  if (limit === "invalid") {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_LIMIT",
        message: `Query parameter limit must be an integer between 1 and ${F06_MAX_PAGE_LIMIT}`,
        correlationId: auth.correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(auth.correlationId) }
    );
  }

  const cursor = url.searchParams.get("cursor")?.trim() || undefined;

  try {
    const page = getAmpPollService().getPaginatedResults({
      tenantId: auth.tenantId,
      queryId,
      cursor,
      limit,
    });
    return NextResponse.json(page, {
      status: 200,
      headers: buildStandardHeaders(auth.correlationId),
    });
  } catch (err) {
    return handleGetError(err, auth.correlationId);
  }
}

function formatPostResponse(
  result: FederatedPollQueryResult,
  acceptHeader: string,
  correlationId: string
): NextResponse | Response {
  const accept = acceptHeader.toLowerCase();
  const extraHeaders: Record<string, string> = {
    "x-idempotent-replay": String(result.idempotentReplay),
    "x-audit-checksum": result.auditChecksum,
    "x-degraded-fallback": String(result.degradedFallback),
    "x-memory-spilled": String(result.memoryGuard.spilledToDisk),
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
  if (err instanceof InvalidCursorError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 400, headers: buildStandardHeaders(correlationId) }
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
      message: "Unexpected error during AMP-for-Email federated poll execution",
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
    const result = await getAmpPollService().executeFederatedPollQuery({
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
