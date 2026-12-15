import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { checkAuthzedHealth, getAuthzedClient, isAuthzedEnabled } from "@/lib/authzed";
import {
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
} from "../../../../../../../core/shared/contracts/own19_rebac_openmls_v1";
import {
  Own19ProviderUnavailableError,
  SharedAuthzedRebacAdapter,
} from "../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import {
  DagValidationError,
  OpenMlsDowngradeError,
} from "../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_schema";
import {
  type F01SseFrame,
  IdempotencyConflictError,
  SchemaValidationError,
  SharedAuthzedRebacService,
  TenantIsolationError,
} from "../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_service";

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,256}$/;

const INSPECTED_HEADER_NAMES = [
  "authorization",
  "x-api-key",
  "x-authenticated-tenant-id",
  "x-tenant-id",
  "idempotency-key",
  "x-correlation-id",
] as const;

export interface AuthenticatedTenantSuccess {
  ok: true;
  tenantId: string;
  correlationId: string;
}

export interface AuthenticatedTenantFailure {
  ok: false;
  status: 400 | 401 | 403;
  envelope: Ses2ErrorEnvelope;
  correlationId: string;
}

export type AuthenticatedTenantResult = AuthenticatedTenantSuccess | AuthenticatedTenantFailure;

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function buildCorrelationId(request: NextRequest): string {
  const headerVal = request.headers.get("x-correlation-id");
  if (headerVal && headerVal.length > 0 && headerVal.length <= 128 && !hasControlCharacters(headerVal)) {
    return headerVal;
  }
  return `corr_${randomUUID()}`;
}

function buildAuthFailure(
  status: 400 | 401 | 403,
  code: string,
  message: string,
  correlationId: string
): AuthenticatedTenantFailure {
  return {
    ok: false,
    status,
    correlationId,
    envelope: {
      code,
      retryable: false,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message,
    },
  };
}

function findHeaderWithControlChars(request: NextRequest): string | null {
  for (const headerName of INSPECTED_HEADER_NAMES) {
    const value = request.headers.get(headerName);
    if (value !== null && hasControlCharacters(value)) {
      return headerName;
    }
  }
  return null;
}

function extractTenantFromToken(rawToken: string): string | null {
  const token = rawToken.trim();
  if (token.length === 0) {
    return null;
  }
  // Format 1: fmg_tenant_<tenantId>.<sig>
  if (token.startsWith("fmg_tenant_")) {
    const rest = token.slice("fmg_tenant_".length);
    const dotIdx = rest.indexOf(".");
    if (dotIdx <= 0 || dotIdx === rest.length - 1) {
      return null;
    }
    const tenantId = rest.slice(0, dotIdx);
    const sig = rest.slice(dotIdx + 1);
    if (sig.length < 4 || !TENANT_ID_PATTERN.test(tenantId)) {
      return null;
    }
    return tenantId;
  }
  // Format 2: tenant:<tenantId>
  if (token.startsWith("tenant:")) {
    const tenantId = token.slice("tenant:".length);
    if (!TENANT_ID_PATTERN.test(tenantId)) {
      return null;
    }
    return tenantId;
  }
  return null;
}

function extractTenantFromAuthorizationHeader(
  authHeader: string,
  correlationId: string
): { ok: true; tenantId: string | null } | AuthenticatedTenantFailure {
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!bearerMatch) {
    return buildAuthFailure(
      401,
      "F01_UNAUTHENTICATED",
      "Malformed Authorization header; expected Bearer token",
      correlationId
    );
  }
  return { ok: true, tenantId: extractTenantFromToken(bearerMatch[1]) };
}

function resolveTenantFromAuthHeaders(
  request: NextRequest,
  correlationId: string
): { ok: true; tenantId: string } | AuthenticatedTenantFailure {
  const gatewayTenantHeader = request.headers.get("x-authenticated-tenant-id")?.trim();
  if (gatewayTenantHeader) {
    if (!TENANT_ID_PATTERN.test(gatewayTenantHeader)) {
      return buildAuthFailure(
        401,
        "F01_UNAUTHENTICATED",
        "Malformed x-authenticated-tenant-id header",
        correlationId
      );
    }
    return { ok: true, tenantId: gatewayTenantHeader };
  }

  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const authResult = extractTenantFromAuthorizationHeader(authHeader, correlationId);
    if (!authResult.ok) {
      return authResult;
    }
    if (authResult.tenantId) {
      return { ok: true, tenantId: authResult.tenantId };
    }
  }

  const apiKeyHeader = request.headers.get("x-api-key");
  const apiKeyTenant = apiKeyHeader ? extractTenantFromToken(apiKeyHeader) : null;
  if (apiKeyTenant) {
    return { ok: true, tenantId: apiKeyTenant };
  }

  return buildAuthFailure(
    401,
    "F01_UNAUTHENTICATED",
    "Missing or invalid tenant authentication credentials",
    correlationId
  );
}

/**
 * Deterministic tenant authentication and cross-tenant IDOR header enforcement.
 */
export function resolveAuthenticatedTenant(request: NextRequest): AuthenticatedTenantResult {
  const correlationId = buildCorrelationId(request);

  const invalidHeader = findHeaderWithControlChars(request);
  if (invalidHeader !== null) {
    return buildAuthFailure(
      400,
      "F01_INVALID_HEADER",
      `Header "${invalidHeader}" contains illegal control characters`,
      correlationId
    );
  }

  const resolved = resolveTenantFromAuthHeaders(request, correlationId);
  if (!resolved.ok) {
    return resolved;
  }

  const requestedTenantHeader = request.headers.get("x-tenant-id")?.trim();
  if (requestedTenantHeader && requestedTenantHeader !== resolved.tenantId) {
    return buildAuthFailure(
      403,
      "F01_TENANT_ISOLATION_VIOLATION",
      "X-Tenant-Id does not match authenticated tenant context",
      correlationId
    );
  }

  return {
    ok: true,
    tenantId: resolved.tenantId,
    correlationId,
  };
}

function errorToHttpResponse(
  error: unknown,
  correlationId: string
): { status: number; envelope: Ses2ErrorEnvelope } {
  if (error instanceof Own19ProviderUnavailableError) {
    return {
      status: 503,
      envelope: {
        code: OWN19_PROVIDER_UNAVAILABLE_CODE,
        retryable: error.envelope.retryable,
        degraded_fallback_used: error.envelope.degraded_fallback_used,
        correlation_id: error.envelope.correlation_id || correlationId,
        message: error.envelope.message ?? error.message,
      },
    };
  }

  if (error instanceof SchemaValidationError) {
    return {
      status: 400,
      envelope: {
        code: error.code,
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: error.message,
      },
    };
  }

  if (error instanceof DagValidationError) {
    return {
      status: 400,
      envelope: {
        code: error.code,
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: error.message,
      },
    };
  }

  if (error instanceof TenantIsolationError) {
    return {
      status: 403,
      envelope: {
        code: error.code,
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: error.message,
      },
    };
  }

  if (error instanceof IdempotencyConflictError) {
    return {
      status: 409,
      envelope: {
        code: error.code,
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: error.message,
      },
    };
  }

  if (error instanceof OpenMlsDowngradeError) {
    return {
      status: 422,
      envelope: {
        code: error.code,
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: error.message,
      },
    };
  }

  const fallbackMessage = error instanceof Error ? error.message : "Internal F01 service error";
  return {
    status: 500,
    envelope: {
      code: "F01_INTERNAL_ERROR",
      retryable: true,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message: fallbackMessage,
    },
  };
}

function serializeSseFrame(frame: F01SseFrame): string {
  return `event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
}

export interface F01RouteHandlerDeps {
  adapter?: SharedAuthzedRebacAdapter;
  service?: SharedAuthzedRebacService;
}

export interface F01RouteHandlers {
  GET: (request: NextRequest) => Promise<Response>;
  POST: (request: NextRequest) => Promise<Response>;
  OPTIONS: () => Promise<Response>;
}

function createDefaultRuntime(): {
  adapter: SharedAuthzedRebacAdapter;
  service: SharedAuthzedRebacService;
} {
  const authzedEnabled = isAuthzedEnabled();
  const adapter = new SharedAuthzedRebacAdapter({
    authzedClient: authzedEnabled ? getAuthzedClient() : null,
    standaloneLocalOnly: !authzedEnabled,
    healthProbe: authzedEnabled
      ? async () => {
          const result = await checkAuthzedHealth();
          return result.status === "healthy";
        }
      : undefined,
  });
  const service = new SharedAuthzedRebacService({ adapter });
  return { adapter, service };
}

export function createF01RouteHandlers(deps?: F01RouteHandlerDeps): F01RouteHandlers {
  let cachedRuntime: {
    adapter: SharedAuthzedRebacAdapter;
    service: SharedAuthzedRebacService;
  } | null = null;

  const getRuntime = (): {
    adapter: SharedAuthzedRebacAdapter;
    service: SharedAuthzedRebacService;
  } => {
    if (deps?.service) {
      return {
        adapter: deps.adapter ?? new SharedAuthzedRebacAdapter({ standaloneLocalOnly: true }),
        service: deps.service,
      };
    }
    if (deps?.adapter) {
      if (!cachedRuntime) {
        cachedRuntime = {
          adapter: deps.adapter,
          service: new SharedAuthzedRebacService({ adapter: deps.adapter }),
        };
      }
      return cachedRuntime;
    }
    if (!cachedRuntime) {
      cachedRuntime = createDefaultRuntime();
    }
    return cachedRuntime;
  };

  const GET = async (request: NextRequest): Promise<Response> => {
    const correlationId = buildCorrelationId(request);
    const { searchParams } = request.nextUrl;
    const isHealthQuery = searchParams.get("health") === "true" || searchParams.get("mode") === "health";

    if (isHealthQuery) {
      const { adapter, service } = getRuntime();
      const health = await adapter.probeHealth(correlationId);
      const observability = service.getObservabilitySnapshot();
      const circuitBreakerState = health.circuitState.toLowerCase();
      return NextResponse.json(
        {
          status: health.healthy ? "healthy" : "degraded",
          contract: OWN19_CONTRACT_ID,
          owner: OWN19_OWNER,
          milestone: OWN19_FROZEN_MILESTONE,
          circuitBreakerState,
          cacheTtlMs: SES1_READ_CACHE_TTL_MS,
          otelRingBufferCapacity: observability.featureFlags.otelRingBufferCapacity,
          checkedAt: new Date().toISOString(),
        },
        {
          status: 200,
          headers: {
            "X-Correlation-Id": correlationId,
          },
        }
      );
    }

    const auth = resolveAuthenticatedTenant(request);
    if (!auth.ok) {
      return NextResponse.json(auth.envelope, {
        status: auth.status,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }

    const stateId = searchParams.get("id") ?? undefined;
    const idempotencyKey =
      searchParams.get("idempotencyKey") ?? searchParams.get("idempotency_key") ?? undefined;

    if (!stateId && !idempotencyKey) {
      const envelope: Ses2ErrorEnvelope = {
        code: "F01_MISSING_QUERY_PARAM",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: auth.correlationId,
        message: 'Provide either "id" or "idempotencyKey" query parameter',
      };
      return NextResponse.json(envelope, {
        status: 400,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }

    try {
      const { service } = getRuntime();
      const stateRecord = await service.getStateForTenant(auth.tenantId, {
        id: stateId,
        idempotencyKey,
      });

      if (!stateRecord) {
        const envelope: Ses2ErrorEnvelope = {
          code: "F01_STATE_NOT_FOUND",
          retryable: false,
          degraded_fallback_used: false,
          correlation_id: auth.correlationId,
          message: "Requested state record was not found",
        };
        return NextResponse.json(envelope, {
          status: 404,
          headers: { "X-Correlation-Id": auth.correlationId },
        });
      }

      return NextResponse.json(
        {
          state: stateRecord,
          correlationId: auth.correlationId,
        },
        {
          status: 200,
          headers: { "X-Correlation-Id": auth.correlationId },
        }
      );
    } catch (error) {
      const mapped = errorToHttpResponse(error, auth.correlationId);
      return NextResponse.json(mapped.envelope, {
        status: mapped.status,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }
  };

  const POST = async (request: NextRequest): Promise<Response> => {
    const auth = resolveAuthenticatedTenant(request);
    if (!auth.ok) {
      return NextResponse.json(auth.envelope, {
        status: auth.status,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }

    const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
    if (!idempotencyKey || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      const envelope: Ses2ErrorEnvelope = {
        code: "F01_INVALID_IDEMPOTENCY_KEY",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: auth.correlationId,
        message: "Idempotency-Key header is required (1-128 chars, alphanumeric plus _ - . :)",
      };
      return NextResponse.json(envelope, {
        status: 400,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      const envelope: Ses2ErrorEnvelope = {
        code: "F01_INVALID_JSON",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: auth.correlationId,
        message: "Request body must be valid JSON",
      };
      return NextResponse.json(envelope, {
        status: 400,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }

    const acceptHeader = request.headers.get("accept") ?? "";
    const isSseMode =
      acceptHeader.toLowerCase().includes("text/event-stream") ||
      request.nextUrl.searchParams.get("stream") === "true";

    const { service } = getRuntime();

    if (isSseMode) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            const generator = service.streamExecution({
              authenticatedTenantId: auth.tenantId,
              idempotencyKey,
              correlationId: auth.correlationId,
              rawBody,
            });
            for await (const frame of generator) {
              controller.enqueue(encoder.encode(serializeSseFrame(frame)));
            }
          } catch (error) {
            const mapped = errorToHttpResponse(error, auth.correlationId);
            const errorFrame = `event: error\ndata: ${JSON.stringify(mapped.envelope)}\n\n`;
            controller.enqueue(encoder.encode(errorFrame));
          } finally {
            controller.close();
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Correlation-Id": auth.correlationId,
        },
      });
    }

    try {
      const execution = await service.execute({
        authenticatedTenantId: auth.tenantId,
        idempotencyKey,
        correlationId: auth.correlationId,
        rawBody,
      });

      if (execution.httpStatus >= 400 && execution.errorEnvelope) {
        return NextResponse.json(execution.errorEnvelope, {
          status: execution.httpStatus,
          headers: {
            "X-Correlation-Id": execution.correlationId,
            "X-Audit-Checksum": execution.state.audit_checksum,
            "X-Idempotency-Replayed": String(execution.replayed),
          },
        });
      }

      return NextResponse.json(
        {
          ok: true,
          contract: OWN19_CONTRACT_ID,
          status: execution.state.status,
          state: execution.state,
          event: execution.cloudEvent,
          result: execution.result,
          degradedFallbackUsed: execution.degradedFallbackUsed,
          correlationId: execution.correlationId,
        },
        {
          status: execution.httpStatus,
          headers: {
            "X-Correlation-Id": execution.correlationId,
            "X-Audit-Checksum": execution.state.audit_checksum,
            "X-Idempotency-Replayed": String(execution.replayed),
          },
        }
      );
    } catch (error) {
      const mapped = errorToHttpResponse(error, auth.correlationId);
      return NextResponse.json(mapped.envelope, {
        status: mapped.status,
        headers: { "X-Correlation-Id": auth.correlationId },
      });
    }
  };

  const OPTIONS = async (): Promise<Response> =>
    new Response(null, {
      status: 204,
      headers: {
        Allow: "GET, POST, OPTIONS",
      },
    });

  return { GET, POST, OPTIONS };
}

const defaultHandlers = createF01RouteHandlers();

export const GET = (request: NextRequest): Promise<Response> => defaultHandlers.GET(request);
export const POST = (request: NextRequest): Promise<Response> => defaultHandlers.POST(request);
export const OPTIONS = (): Promise<Response> => defaultHandlers.OPTIONS();
