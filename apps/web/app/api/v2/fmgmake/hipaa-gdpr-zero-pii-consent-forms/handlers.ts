import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { checkAuthzedHealth } from "@/lib/authzed";
import {
  type F07HealthResponse,
  F07_CLOUDEVENT_TYPE,
  F07_CONTRACT_VERSION,
  F07_DISPATCH_LAG_BUDGET_MS,
  F07_ENTITY_NAME,
  F07_FALLBACK_BUDGET_MS,
  F07_FEATURE_ID,
  F07_REUSE_ENTITY,
  F07_SUSTAINED_TRIGGERS_PER_MIN_TARGET,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OpenMlsDowngradeError,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
  ZeroPiiViolationError,
} from "../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_schema";
import {
  AuditChecksumTamperError,
  type ConsentFormDispatchResult,
  type F07ProgressEvent,
  HipaaGdprZeroPiiConsentFormsService,
  IdempotencyConflictError,
  RebacDeniedError,
} from "../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_service";

let defaultService = new HipaaGdprZeroPiiConsentFormsService();

export function setHipaaGdprConsentServiceForTests(service: HipaaGdprZeroPiiConsentFormsService): void {
  defaultService = service;
}

export function resetHipaaGdprConsentServiceForTests(): void {
  defaultService = new HipaaGdprZeroPiiConsentFormsService();
}

const TENANT_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{1,127}$/;

function createCorrelationId(req: NextRequest): string {
  const fromHeader = req.headers.get("x-correlation-id")?.trim();
  if (fromHeader && fromHeader.length >= 4 && fromHeader.length <= 128) {
    return fromHeader;
  }
  return `corr_f07_${Date.now().toString(36)}`;
}

function buildSes2Error(params: {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly correlationId: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}): NextResponse<Ses2ErrorEnvelope> {
  const body: Ses2ErrorEnvelope = {
    error: {
      code: params.code,
      message: params.message,
      featureId: F07_FEATURE_ID,
      contractVersion: F07_CONTRACT_VERSION,
      correlationId: params.correlationId,
      retryable: params.retryable,
      degradedFallbackAvailable: true,
      ...(params.details ? { details: params.details } : {}),
    },
  };
  return NextResponse.json(body, {
    status: params.status,
    headers: {
      "x-correlation-id": params.correlationId,
      "x-f07-contract-version": F07_CONTRACT_VERSION,
    },
  });
}

function extractBearerTenant(authHeader: string | null): string | undefined {
  if (!authHeader) {
    return undefined;
  }
  const match = /^Bearer\s+tenant:([a-zA-Z0-9][a-zA-Z0-9_.:-]{1,127})$/.exec(authHeader.trim());
  return match?.[1];
}

function resolveAuthenticatedTenant(
  req: NextRequest,
  correlationId: string
): { readonly tenantId: string } | { readonly errorResponse: NextResponse<Ses2ErrorEnvelope> } {
  const headerTenant =
    req.headers.get("x-tenant-id")?.trim() ?? req.headers.get("x-meridian-tenant-id")?.trim();
  const bearerTenant = extractBearerTenant(req.headers.get("authorization"));
  const resourceTenant = req.headers.get("x-resource-tenant-id")?.trim();

  const resolvedTenant = headerTenant || bearerTenant;
  if (!resolvedTenant || !TENANT_ID_REGEX.test(resolvedTenant)) {
    return {
      errorResponse: buildSes2Error({
        status: 401,
        code: "UNAUTHORIZED_TENANT_CONTEXT",
        message: "Missing or invalid authenticated tenant context",
        correlationId,
        retryable: false,
      }),
    };
  }

  if (
    (headerTenant && bearerTenant && headerTenant !== bearerTenant) ||
    (resourceTenant && resourceTenant !== resolvedTenant)
  ) {
    return {
      errorResponse: buildSes2Error({
        status: 403,
        code: "IDOR_CROSS_TENANT_FORBIDDEN",
        message: "Cross-tenant access denied under OWN-19 tenant isolation",
        correlationId,
        retryable: false,
      }),
    };
  }

  return { tenantId: resolvedTenant };
}

function resolveStreamMode(req: NextRequest): "json" | "sse" | "ndjson" {
  const queryMode = req.nextUrl.searchParams.get("stream")?.toLowerCase();
  if (queryMode === "sse") {
    return "sse";
  }
  if (queryMode === "ndjson") {
    return "ndjson";
  }
  const accept = req.headers.get("accept")?.toLowerCase() ?? "";
  if (accept.includes("text/event-stream")) {
    return "sse";
  }
  if (accept.includes("application/x-ndjson")) {
    return "ndjson";
  }
  return "json";
}

function formatStreamResponse(params: {
  readonly mode: "sse" | "ndjson";
  readonly progressEvents: readonly F07ProgressEvent[];
  readonly result: ConsentFormDispatchResult;
  readonly correlationId: string;
}): Response {
  const chunks: string[] = [];
  if (params.mode === "sse") {
    for (const ev of params.progressEvents) {
      chunks.push(`event: progress\ndata: ${JSON.stringify(ev)}\n\n`);
    }
    chunks.push(`event: cloudevent\ndata: ${JSON.stringify(params.result.cloudEvent)}\n\n`);
    chunks.push(`event: completed\ndata: ${JSON.stringify(params.result)}\n\n`);
    return new Response(chunks.join(""), {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        "x-correlation-id": params.correlationId,
        "x-f07-contract-version": F07_CONTRACT_VERSION,
      },
    });
  }

  for (const ev of params.progressEvents) {
    chunks.push(`${JSON.stringify({ event: "progress", data: ev })}\n`);
  }
  chunks.push(`${JSON.stringify({ event: "cloudevent", data: params.result.cloudEvent })}\n`);
  chunks.push(`${JSON.stringify({ event: "completed", data: params.result })}\n`);
  return new Response(chunks.join(""), {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache",
      "x-correlation-id": params.correlationId,
      "x-f07-contract-version": F07_CONTRACT_VERSION,
    },
  });
}

function mapDispatchError(err: unknown, correlationId: string): NextResponse<Ses2ErrorEnvelope> {
  if (err instanceof ZodError) {
    return buildSes2Error({
      status: 400,
      code: "SCHEMA_VALIDATION_FAILED",
      message: "Request payload failed version 2.0.0 schema validation",
      correlationId,
      retryable: false,
      details: { issueCount: err.issues.length },
    });
  }
  if (err instanceof OpenMlsDowngradeError) {
    return buildSes2Error({
      status: 403,
      code: err.code,
      message: err.message,
      correlationId,
      retryable: false,
      details: { receivedSuite: err.receivedSuite },
    });
  }
  if (err instanceof RebacDeniedError) {
    return buildSes2Error({
      status: 403,
      code: err.code,
      message: err.message,
      correlationId,
      retryable: false,
    });
  }
  if (err instanceof IdempotencyConflictError) {
    return buildSes2Error({
      status: 409,
      code: err.code,
      message: err.message,
      correlationId,
      retryable: false,
    });
  }
  if (err instanceof ZeroPiiViolationError) {
    return buildSes2Error({
      status: 422,
      code: err.code,
      message: err.message,
      correlationId,
      retryable: false,
      details: { detectedKinds: err.detectedKinds },
    });
  }
  if (err instanceof AuditChecksumTamperError) {
    return buildSes2Error({
      status: 409,
      code: err.code,
      message: err.message,
      correlationId,
      retryable: false,
    });
  }
  return buildSes2Error({
    status: 500,
    code: "INTERNAL_DISPATCH_ERROR",
    message: "Unexpected error during consent form dispatch",
    correlationId,
    retryable: true,
  });
}

export async function handleGet(req: NextRequest): Promise<Response> {
  const correlationId = createCorrelationId(req);
  const mode = req.nextUrl.searchParams.get("mode")?.toLowerCase() ?? "health";

  if (mode === "health") {
    let authzedStatus: { readonly enabled: boolean; readonly status: "healthy" | "disabled" | "unhealthy" } =
      {
        enabled: false,
        status: "disabled",
      };
    try {
      const check = await checkAuthzedHealth();
      authzedStatus = { enabled: check.status !== "disabled", status: check.status };
    } catch {
      authzedStatus = { enabled: true, status: "unhealthy" };
    }

    const openTargetCircuits = defaultService.getOpenTargetCircuitCount();
    const health: F07HealthResponse = {
      status: authzedStatus.status === "unhealthy" || openTargetCircuits > 0 ? "degraded" : "healthy",
      featureId: F07_FEATURE_ID,
      contractVersion: F07_CONTRACT_VERSION,
      entityName: F07_ENTITY_NAME,
      cloudEventType: F07_CLOUDEVENT_TYPE,
      own19: {
        contractId: OWN19_CONTRACT_ID,
        owner: OWN19_OWNER,
        frozenMilestone: OWN19_FROZEN_MILESTONE,
        reuseEntity: F07_REUSE_ENTITY,
      },
      authzed: authzedStatus,
      openTargetCircuits,
      slaBudgets: {
        sustainedTriggersPerMin: F07_SUSTAINED_TRIGGERS_PER_MIN_TARGET,
        dispatchLagMs: F07_DISPATCH_LAG_BUDGET_MS,
        ses2FallbackMs: F07_FALLBACK_BUDGET_MS,
      },
      readCacheTtlMs: SES1_READ_CACHE_TTL_MS,
    };

    return NextResponse.json(health, {
      status: 200,
      headers: {
        "cache-control": `private, max-age=${Math.floor(SES1_READ_CACHE_TTL_MS / 1000)}`,
        "x-correlation-id": correlationId,
        "x-f07-contract-version": F07_CONTRACT_VERSION,
      },
    });
  }

  if (mode === "queue") {
    const auth = resolveAuthenticatedTenant(req, correlationId);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    try {
      const queue = defaultService.getDurableFallbackQueue(auth.tenantId);
      const stateRecords = defaultService.listTenantStateRecords(auth.tenantId);
      return NextResponse.json(
        {
          featureId: F07_FEATURE_ID,
          contractVersion: F07_CONTRACT_VERSION,
          entityName: F07_ENTITY_NAME,
          tenantId: auth.tenantId,
          durableFallbackQueue: queue,
          stateRecords,
        },
        {
          status: 200,
          headers: {
            "cache-control": "no-store",
            "x-correlation-id": correlationId,
            "x-f07-contract-version": F07_CONTRACT_VERSION,
          },
        }
      );
    } catch (err) {
      return mapDispatchError(err, correlationId);
    }
  }

  return buildSes2Error({
    status: 400,
    code: "INVALID_QUERY_MODE",
    message: `Unsupported mode '${mode}'; expected 'health' or 'queue'`,
    correlationId,
    retryable: false,
  });
}

export async function handlePost(req: NextRequest): Promise<Response> {
  const correlationId = createCorrelationId(req);
  const auth = resolveAuthenticatedTenant(req, correlationId);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }

  const idempotencyKey = req.headers.get("idempotency-key")?.trim();
  if (!idempotencyKey || idempotencyKey.length < 4 || idempotencyKey.length > 256) {
    return buildSes2Error({
      status: 400,
      code: "MISSING_IDEMPOTENCY_KEY",
      message: "Idempotency-Key header is required (4-256 characters)",
      correlationId,
      retryable: false,
    });
  }

  let rawPayload: unknown;
  try {
    rawPayload = await req.json();
  } catch {
    return buildSes2Error({
      status: 400,
      code: "INVALID_JSON_BODY",
      message: "Request body must be valid JSON",
      correlationId,
      retryable: false,
    });
  }

  const streamMode = resolveStreamMode(req);
  const progressEvents: F07ProgressEvent[] = [];

  try {
    const result = await defaultService.dispatchConsentForms({
      tenantId: auth.tenantId,
      idempotencyKey,
      correlationId,
      rawPayload,
      onProgress: (ev) => {
        progressEvents.push(ev);
      },
    });

    if (streamMode === "sse" || streamMode === "ndjson") {
      return formatStreamResponse({
        mode: streamMode,
        progressEvents,
        result,
        correlationId,
      });
    }

    return NextResponse.json(result, {
      status: 200,
      headers: {
        "x-correlation-id": correlationId,
        "x-f07-contract-version": F07_CONTRACT_VERSION,
        "x-idempotency-replayed": result.replayed ? "true" : "false",
      },
    });
  } catch (err) {
    return mapDispatchError(err, correlationId);
  }
}
