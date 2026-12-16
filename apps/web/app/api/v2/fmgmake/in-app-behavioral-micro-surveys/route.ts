import { NextRequest, NextResponse } from "next/server";
import { checkAuthzedHealth, getAuthzedClient, isAuthzedEnabled } from "@/lib/authzed";
import {
  InAppMicroSurveyAdapter,
  type MicroSurveyPoolClientLike,
  Own19ProviderUnavailableError,
} from "../../../../../../../core/in-app/in_app_behavioral_micro_surveys_adapter";
import {
  type F02HealthResponse,
  F02_CLOUDEVENT_TYPE,
  F02_FEATURE_ID,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OpenMlsDowngradeError,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
  sha256Hex,
} from "../../../../../../../core/in-app/in_app_behavioral_micro_surveys_schema";
import {
  ChecksumMismatchError,
  type F02BidiStreamFrame,
  type F02StateStore,
  IdempotencyConflictError,
  InAppBehavioralMicroSurveysService,
  SchemaValidationError,
  TenantIsolationError,
} from "../../../../../../../core/in-app/in_app_behavioral_micro_surveys_service";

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
  return `corr_f02_${sha256Hex(seed).slice(0, 16)}`;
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

function findInvalidControlHeader(request: NextRequest): string | null {
  for (const name of INSPECTED_HEADERS) {
    const val = request.headers.get(name);
    if (val !== null && hasControlCharacters(val)) {
      return name;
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

function resolveAuthenticatedTenant(request: NextRequest): AuthResult {
  const correlationId = buildCorrelationId(request);
  const badHeader = findInvalidControlHeader(request);
  if (badHeader !== null) {
    return {
      ok: false,
      status: 400,
      correlationId,
      envelope: {
        code: "F02_INVALID_HEADER",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: `Header "${badHeader}" contains forbidden control characters`,
      },
    };
  }

  const authenticatedTenant = extractTenantFromCredentials(request);

  if (authenticatedTenant === null) {
    return {
      ok: false,
      status: 401,
      correlationId,
      envelope: {
        code: "F02_UNAUTHENTICATED",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: "Valid tenant authentication credential is required",
      },
    };
  }

  const headerTenant = request.headers.get("x-tenant-id")?.trim();
  if (headerTenant !== undefined && headerTenant.length > 0 && headerTenant !== authenticatedTenant) {
    return {
      ok: false,
      status: 403,
      correlationId,
      envelope: {
        code: "F02_TENANT_ISOLATION_VIOLATION",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: correlationId,
        message: "X-Tenant-Id header does not match authenticated tenant",
      },
    };
  }

  return { ok: true, tenantId: authenticatedTenant, correlationId };
}

function createDefaultPoolClient(): MicroSurveyPoolClientLike | undefined {
  if (!isAuthzedEnabled()) {
    return undefined;
  }
  const authzedClient = getAuthzedClient();
  if (!authzedClient) {
    return undefined;
  }
  return {
    healthProbe: async () => {
      const start = Date.now();
      const health = await checkAuthzedHealth();
      return {
        healthy: health.status === "healthy",
        latencyMs: Date.now() - start,
      };
    },
  };
}

function mapErrorToResponse(err: unknown, correlationId: string): NextResponse {
  if (err instanceof Own19ProviderUnavailableError) {
    return NextResponse.json(err.envelope, {
      status: 503,
      headers: { "X-Correlation-Id": correlationId },
    });
  }
  if (err instanceof TenantIsolationError) {
    const env: Ses2ErrorEnvelope = {
      code: err.code,
      retryable: false,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message: err.message,
    };
    return NextResponse.json(env, { status: 403, headers: { "X-Correlation-Id": correlationId } });
  }
  if (err instanceof IdempotencyConflictError) {
    const env: Ses2ErrorEnvelope = {
      code: err.code,
      retryable: false,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message: err.message,
    };
    return NextResponse.json(env, { status: 409, headers: { "X-Correlation-Id": correlationId } });
  }
  if (err instanceof OpenMlsDowngradeError || err instanceof ChecksumMismatchError) {
    const env: Ses2ErrorEnvelope = {
      code: err.code,
      retryable: false,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message: err.message,
    };
    return NextResponse.json(env, { status: 422, headers: { "X-Correlation-Id": correlationId } });
  }
  if (err instanceof SchemaValidationError) {
    const env: Ses2ErrorEnvelope = {
      code: err.code,
      retryable: false,
      degraded_fallback_used: false,
      correlation_id: correlationId,
      message: err.message,
      ...(err.details !== undefined ? { details: { ...err.details } } : {}),
    };
    return NextResponse.json(env, { status: 400, headers: { "X-Correlation-Id": correlationId } });
  }
  const env: Ses2ErrorEnvelope = {
    code: "OWN19_PROVIDER_UNAVAILABLE",
    retryable: true,
    degraded_fallback_used: false,
    correlation_id: correlationId,
    message: err instanceof Error ? err.message : "Unexpected service error",
  };
  return NextResponse.json(env, { status: 503, headers: { "X-Correlation-Id": correlationId } });
}

function encodeFrame(frame: F02BidiStreamFrame, format: "sse" | "ndjson"): Uint8Array {
  const encoder = new TextEncoder();
  if (format === "ndjson") {
    return encoder.encode(`${JSON.stringify(frame)}\n`);
  }
  return encoder.encode(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`);
}

export interface F02RouteRuntimeOptions {
  readonly adapter?: InAppMicroSurveyAdapter;
  readonly service?: InAppBehavioralMicroSurveysService;
  readonly store?: F02StateStore;
}

export function createF02RouteHandlers(options: F02RouteRuntimeOptions = {}) {
  let cachedRuntime: {
    adapter: InAppMicroSurveyAdapter;
    service: InAppBehavioralMicroSurveysService;
  } | null = null;

  const getRuntime = () => {
    if (cachedRuntime === null) {
      const adapter =
        options.adapter ??
        new InAppMicroSurveyAdapter({
          poolClient: createDefaultPoolClient(),
        });
      const service =
        options.service ??
        new InAppBehavioralMicroSurveysService({
          adapter,
          store: options.store,
        });
      cachedRuntime = { adapter, service };
    }
    return cachedRuntime;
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
    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      const envelope: Ses2ErrorEnvelope = {
        code: "F02_INVALID_IDEMPOTENCY_KEY",
        retryable: false,
        degraded_fallback_used: false,
        correlation_id: auth.correlationId,
        message: "Valid Idempotency-Key header (1-256 safe chars) is required",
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
        code: "F02_INVALID_JSON",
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

    const { service } = getRuntime();
    const accept = (request.headers.get("accept") ?? "").toLowerCase();
    const streamQuery = request.nextUrl.searchParams.get("stream") === "true";
    const modeQuery = request.nextUrl.searchParams.get("mode")?.toLowerCase();
    const isNdjson = accept.includes("application/x-ndjson") || modeQuery === "bidi";
    const isSse = !isNdjson && (accept.includes("text/event-stream") || streamQuery);

    if (isSse || isNdjson) {
      const format: "sse" | "ndjson" = isNdjson ? "ndjson" : "sse";
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            for await (const frame of service.executeBidiStream({
              authenticatedTenantId: auth.tenantId,
              idempotencyKey,
              rawBody,
              correlationId: auth.correlationId,
            })) {
              controller.enqueue(encodeFrame(frame, format));
            }
          } finally {
            controller.close();
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type":
            format === "ndjson" ? "application/x-ndjson; charset=utf-8" : "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Correlation-Id": auth.correlationId,
          "X-CloudEvent-Type": F02_CLOUDEVENT_TYPE,
        },
      });
    }

    try {
      const execution = await service.execute({
        authenticatedTenantId: auth.tenantId,
        idempotencyKey,
        rawBody,
        correlationId: auth.correlationId,
      });

      if (execution.errorEnvelope !== undefined) {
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
          featureId: F02_FEATURE_ID,
          contract: OWN19_CONTRACT_ID,
          status: execution.state.status,
          state: execution.state,
          event: execution.cloudEvent,
          result: execution.result,
          replayed: execution.replayed,
          degradedFallbackUsed: execution.degradedFallbackUsed,
          correlationId: execution.correlationId,
        },
        {
          status: execution.httpStatus,
          headers: {
            "X-Correlation-Id": execution.correlationId,
            "X-Audit-Checksum": execution.state.audit_checksum,
            "X-Idempotency-Replayed": String(execution.replayed),
            "X-CloudEvent-Type": F02_CLOUDEVENT_TYPE,
          },
        }
      );
    } catch (err: unknown) {
      return mapErrorToResponse(err, auth.correlationId);
    }
  };

  const GET = async (request: NextRequest): Promise<Response> => {
    const correlationId = buildCorrelationId(request);
    const { searchParams } = request.nextUrl;
    const isHealthQuery = searchParams.get("health") === "true" || searchParams.get("mode") === "health";

    if (isHealthQuery) {
      // Strictly zero-PII, zero-tenant-data health response
      const { adapter, service } = getRuntime();
      const health = await adapter.probeHealth(correlationId);
      const flags = service.getFeatureFlags();
      const circuitState = health.circuitState.toLowerCase() as F02HealthResponse["circuitBreakerState"];
      const body: F02HealthResponse = {
        status: health.healthy ? "healthy" : "degraded",
        featureId: F02_FEATURE_ID,
        contract: OWN19_CONTRACT_ID,
        owner: OWN19_OWNER,
        milestone: OWN19_FROZEN_MILESTONE,
        circuitBreakerState: circuitState,
        cacheTtlMs: SES1_READ_CACHE_TTL_MS,
        otelRingBufferCapacity: flags.otelRingBufferCapacity,
        checkedAt: new Date().toISOString(),
      };
      return NextResponse.json(body, {
        status: 200,
        headers: { "X-Correlation-Id": correlationId },
      });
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
        code: "F02_MISSING_QUERY_PARAM",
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
      const record = stateId
        ? await service.getStateById(auth.tenantId, stateId)
        : await service.getStateByIdempotencyKey(auth.tenantId, idempotencyKey ?? "");

      if (record === null) {
        const envelope: Ses2ErrorEnvelope = {
          code: "F02_STATE_NOT_FOUND",
          retryable: false,
          degraded_fallback_used: false,
          correlation_id: auth.correlationId,
          message: "Requested state record was not found for authenticated tenant",
        };
        return NextResponse.json(envelope, {
          status: 404,
          headers: { "X-Correlation-Id": auth.correlationId },
        });
      }

      return NextResponse.json(
        {
          state: record,
          correlationId: auth.correlationId,
        },
        {
          status: 200,
          headers: {
            "X-Correlation-Id": auth.correlationId,
            "X-Audit-Checksum": record.audit_checksum,
          },
        }
      );
    } catch (err: unknown) {
      return mapErrorToResponse(err, auth.correlationId);
    }
  };

  const OPTIONS = async (): Promise<Response> =>
    new Response(null, {
      status: 204,
      headers: {
        Allow: "GET, POST, OPTIONS",
        "X-Feature-Id": F02_FEATURE_ID,
        "X-Contract-Id": OWN19_CONTRACT_ID,
      },
    });

  return { POST, GET, OPTIONS };
}

const defaultHandlers = createF02RouteHandlers();

export const POST = defaultHandlers.POST;
export const GET = defaultHandlers.GET;
export const OPTIONS = defaultHandlers.OPTIONS;
