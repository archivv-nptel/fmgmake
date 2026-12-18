import {
  FEATURE_ID,
  RouterPostActionSchema,
  RouterServiceError,
  defaultUnifiedAiRouterService,
} from "../../../../../../../ai/router";
import type { RouterPostAction, UnifiedAiRouterService } from "../../../../../../../ai/router";

interface AuthContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function extractAuthContext(request: Request): AuthContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";
  if (!actorId || !tenantId || !rawRoles) {
    return null;
  }
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
  if (roles.length === 0) {
    return null;
  }
  return { actorId, tenantId, roles };
}

function isCrossTenantRequest(requestedTenantId: string | null | undefined, authTenantId: string): boolean {
  return Boolean(requestedTenantId && requestedTenantId !== authTenantId);
}

async function parseJsonBody(
  request: Request
): Promise<{ readonly ok: true; readonly data: unknown } | { readonly ok: false }> {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

function executePostAction(
  auth: AuthContext,
  payload: RouterPostAction,
  service: UnifiedAiRouterService
): Response {
  if (payload.action === "route_prompt") {
    const trace = service.routePrompt(auth.actorId, auth.tenantId, payload);
    return jsonResponse({ featureId: FEATURE_ID, trace }, 201);
  }
  if (payload.action === "update_policy") {
    const policy = service.updatePolicy(auth.tenantId, payload);
    return jsonResponse({ featureId: FEATURE_ID, policy }, 200);
  }
  const policy = service.setDegradedMode(auth.tenantId, payload.enabled);
  return jsonResponse({ featureId: FEATURE_ID, policy }, 200);
}

export async function handleGet(
  request: Request,
  service: UnifiedAiRouterService = defaultUnifiedAiRouterService
): Promise<Response> {
  const auth = extractAuthContext(request);
  if (!auth) {
    return jsonResponse({ error: "UNAUTHORIZED", message: "Missing required ReBAC auth headers" }, 401);
  }

  const url = new URL(request.url);
  const queryTenantId = url.searchParams.get("tenantId");
  if (isCrossTenantRequest(queryTenantId, auth.tenantId)) {
    return jsonResponse({ error: "FORBIDDEN", message: "Cross-tenant access denied" }, 403);
  }

  return jsonResponse(service.getSummary(auth.tenantId), 200);
}

export async function handlePost(
  request: Request,
  service: UnifiedAiRouterService = defaultUnifiedAiRouterService
): Promise<Response> {
  const auth = extractAuthContext(request);
  if (!auth) {
    return jsonResponse({ error: "UNAUTHORIZED", message: "Missing required ReBAC auth headers" }, 401);
  }

  const bodyResult = await parseJsonBody(request);
  if (!bodyResult.ok) {
    return jsonResponse({ error: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
  }

  const parsed = RouterPostActionSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid router request payload",
        issues: parsed.error.issues,
      },
      400
    );
  }

  if (isCrossTenantRequest(parsed.data.tenantId, auth.tenantId)) {
    return jsonResponse({ error: "FORBIDDEN", message: "Cross-tenant mutation denied" }, 403);
  }

  try {
    return executePostAction(auth, parsed.data, service);
  } catch (error) {
    if (error instanceof RouterServiceError) {
      return jsonResponse({ error: error.code, message: error.message }, error.statusCode);
    }
    return jsonResponse({ error: "INTERNAL_ERROR", message: "Unexpected AI router error" }, 500);
  }
}

export async function handleDelete(
  request: Request,
  service: UnifiedAiRouterService = defaultUnifiedAiRouterService
): Promise<Response> {
  const auth = extractAuthContext(request);
  if (!auth) {
    return jsonResponse({ error: "UNAUTHORIZED", message: "Missing required ReBAC auth headers" }, 401);
  }

  const url = new URL(request.url);
  const queryTenantId = url.searchParams.get("tenantId");
  if (isCrossTenantRequest(queryTenantId, auth.tenantId)) {
    return jsonResponse({ error: "FORBIDDEN", message: "Cross-tenant trace deletion denied" }, 403);
  }

  const traceId = url.searchParams.get("traceId")?.trim() ?? "";
  if (!traceId) {
    return jsonResponse({ error: "VALIDATION_ERROR", message: "Query parameter traceId is required" }, 400);
  }

  const result = service.deleteTrace(auth.tenantId, traceId);
  if (!result.deleted) {
    return jsonResponse({ error: "NOT_FOUND", message: `Trace ${traceId} not found` }, 404);
  }

  return jsonResponse({ featureId: FEATURE_ID, deleted: true, traceId }, 200);
}
