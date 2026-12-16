import { NextRequest, NextResponse } from "next/server";
import { checkAuthzedHealth, isAuthzedEnabled } from "@/lib/authzed";
import { ConditionalGovernanceAdapter } from "../../../../../../../core/conditional/conditional_branching_hidden_fields_adapter";
import {
  DagBoundaryViolationError,
  DagCycleError,
  type F05HealthResponse,
  F05_CLOUDEVENT_TYPE,
  F05_CONTRACT_VERSION,
  F05_ENTITY_NAME,
  F05_FALLBACK_BUDGET_MS,
  F05_FEATURE_ID,
  F05_REUSE_ENTITY,
  F05_VERIFICATION_CACHED_P99_BUDGET_MS,
  F05_VERIFICATION_COLD_P99_BUDGET_MS,
  FailClosedBoundaryError,
  OWN19_CONTRACT_ID,
  OWN19_FROZEN_MILESTONE,
  OWN19_OWNER,
  OpenMlsDowngradeError,
  SES1_READ_CACHE_TTL_MS,
  type Ses2ErrorEnvelope,
  sha256Hex,
} from "../../../../../../../core/conditional/conditional_branching_hidden_fields_schema";
import {
  AuditChainTamperError,
  ChecksumMismatchError,
  ConditionalBranchingHiddenFieldsService,
  type ConditionalEvaluationResult,
  IdempotencyConflictError,
  SchemaValidationError,
  TenantIsolationError,
} from "../../../../../../../core/conditional/conditional_branching_hidden_fields_service";

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,256}$/;
const RULE_SET_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;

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

let sharedService: ConditionalBranchingHiddenFieldsService | null = null;

export function getConditionalService(): ConditionalBranchingHiddenFieldsService {
  sharedService ??= new ConditionalBranchingHiddenFieldsService({
    adapter: new ConditionalGovernanceAdapter(),
  });
  return sharedService;
}

export function setConditionalServiceForTesting(
  service: ConditionalBranchingHiddenFieldsService | null
): void {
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
  return `corr_f05_${sha256Hex(seed).slice(0, 16)}`;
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
      featureId: F05_FEATURE_ID,
      contractVersion: F05_CONTRACT_VERSION,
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
    "x-fmgmake-feature-id": F05_FEATURE_ID,
    "x-fmgmake-contract-version": F05_CONTRACT_VERSION,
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
  const circuitState = getConditionalService().getPoolCircuitState();
  const payload: F05HealthResponse = {
    status: circuitState === "OPEN" || authzedStatus === "unhealthy" ? "degraded" : "healthy",
    featureId: F05_FEATURE_ID,
    contractVersion: F05_CONTRACT_VERSION,
    entityName: F05_ENTITY_NAME,
    cloudEventType: F05_CLOUDEVENT_TYPE,
    own19: {
      contractId: OWN19_CONTRACT_ID,
      owner: OWN19_OWNER,
      frozenMilestone: OWN19_FROZEN_MILESTONE,
      reuseEntity: F05_REUSE_ENTITY,
    },
    authzed: {
      enabled: authzedEnabled,
      status: authzedStatus,
    },
    poolCircuitState: circuitState,
    slaBudgetsMs: {
      verificationCachedP99: F05_VERIFICATION_CACHED_P99_BUDGET_MS,
      verificationColdP99: F05_VERIFICATION_COLD_P99_BUDGET_MS,
      ses2Fallback: F05_FALLBACK_BUDGET_MS,
    },
    readCacheTtlMs: SES1_READ_CACHE_TTL_MS,
  };
  return NextResponse.json(payload, {
    status: 200,
    headers: buildStandardHeaders(correlationId),
  });
}

async function handleGrpcCheckRequest(
  url: URL,
  tenantId: string,
  correlationId: string
): Promise<NextResponse> {
  const ruleSetId = url.searchParams.get("ruleSetId")?.trim() ?? "";
  if (!RULE_SET_ID_PATTERN.test(ruleSetId)) {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_RULESET_ID",
        message: "Query parameter ruleSetId is required and must match safe identifier format",
        correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(correlationId) }
    );
  }
  const rawAction = url.searchParams.get("action")?.trim() ?? "conditional:evaluate";
  if (rawAction !== "conditional:evaluate" && rawAction !== "conditional:admin") {
    return NextResponse.json(
      makeSes2Error({
        code: "INVALID_GRPC_ACTION",
        message: "Query parameter action must be conditional:evaluate or conditional:admin",
        correlationId,
        retryable: false,
      }),
      { status: 400, headers: buildStandardHeaders(correlationId) }
    );
  }
  const check = await getConditionalService().executeGrpcLowLatencyCheck({
    tenantId,
    ruleSetId,
    action: rawAction,
  });
  return NextResponse.json(
    {
      featureId: F05_FEATURE_ID,
      contractVersion: F05_CONTRACT_VERSION,
      own19ContractId: OWN19_CONTRACT_ID,
      tenantId,
      ruleSetId,
      action: rawAction,
      ...check,
    },
    {
      status: check.allowed ? 200 : 403,
      headers: buildStandardHeaders(correlationId, {
        "x-grpc-cache-hit": String(check.cached),
      }),
    }
  );
}

export async function handleGet(request: NextRequest): Promise<NextResponse> {
  const correlationId = buildCorrelationId(request);
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") ?? "admin";

  if (mode === "health") {
    return handleHealthRequest(correlationId);
  }

  const auth = authenticateTenant(request);
  if (!auth.ok) {
    return NextResponse.json(auth.envelope, {
      status: auth.status,
      headers: buildStandardHeaders(auth.correlationId),
    });
  }

  if (mode === "grpc_check") {
    return handleGrpcCheckRequest(url, auth.tenantId, auth.correlationId);
  }

  if (mode === "admin") {
    const report = await getConditionalService().getAdminAuditReport(auth.tenantId);
    return NextResponse.json(report, {
      status: report.auditChain.valid ? 200 : 500,
      headers: buildStandardHeaders(auth.correlationId, {
        "x-audit-chain-valid": String(report.auditChain.valid),
      }),
    });
  }

  return NextResponse.json(
    makeSes2Error({
      code: "INVALID_QUERY_MODE",
      message: `Unsupported GET mode "${mode}". Expected health, grpc_check, or admin`,
      correlationId: auth.correlationId,
      retryable: false,
    }),
    { status: 400, headers: buildStandardHeaders(auth.correlationId) }
  );
}

function formatPostResponse(
  result: ConditionalEvaluationResult,
  acceptHeader: string,
  correlationId: string
): NextResponse | Response {
  const accept = acceptHeader.toLowerCase();
  const extraHeaders: Record<string, string> = {
    "x-idempotent-replay": String(result.idempotentReplay),
    "x-audit-checksum": result.auditChecksum,
    "x-audit-chain-hash": result.auditChainEntry.entryHash,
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

  return NextResponse.json(result, {
    status: result.idempotentReplay ? 200 : 201,
    headers: buildStandardHeaders(correlationId, extraHeaders),
  });
}

function mapDomainErrorToResponse(err: unknown, correlationId: string): NextResponse {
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
  if (err instanceof DagCycleError) {
    return NextResponse.json(
      makeSes2Error({
        code: err.code,
        message: err.message,
        correlationId,
        retryable: false,
        details: { cycleNodes: err.cycleNodes },
      }),
      { status: 422, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof DagBoundaryViolationError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 422, headers: buildStandardHeaders(correlationId) }
    );
  }
  if (err instanceof FailClosedBoundaryError) {
    return NextResponse.json(
      makeSes2Error({
        code: err.code,
        message: err.message,
        correlationId,
        retryable: false,
        details: { fieldKey: err.fieldKey },
      }),
      { status: 403, headers: buildStandardHeaders(correlationId) }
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
  return mapStateOrInternalErrorToResponse(err, correlationId);
}

function mapStateOrInternalErrorToResponse(err: unknown, correlationId: string): NextResponse {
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
  if (err instanceof ChecksumMismatchError || err instanceof AuditChainTamperError) {
    return NextResponse.json(
      makeSes2Error({ code: err.code, message: err.message, correlationId, retryable: false }),
      { status: 500, headers: buildStandardHeaders(correlationId) }
    );
  }
  return NextResponse.json(
    makeSes2Error({
      code: "INTERNAL_ERROR",
      message: "Unexpected error during conditional branching and hidden-field evaluation",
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
    const result = await getConditionalService().evaluateBranchingAndHiddenFields({
      tenantId: auth.tenantId,
      idempotencyKey,
      correlationId: auth.correlationId,
      rawPayload: body,
    });
    return formatPostResponse(result, request.headers.get("accept") ?? "", auth.correlationId);
  } catch (err) {
    return mapDomainErrorToResponse(err, auth.correlationId);
  }
}
