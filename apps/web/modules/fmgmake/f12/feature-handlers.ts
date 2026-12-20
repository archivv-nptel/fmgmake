import {
  type FmgMakeRole,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { type Batch3HandlerDeps } from "./auth-resolver";
import { McpPolicyError } from "./f12-mcp-server";
import { CloudEventBridgeError } from "./f13-cloudevents-bridge";
import {
  CiQualityRunSchema,
  CloudEventEnqueueSchema,
  CloudEventTransitionSchema,
  DegradedToggleSchema,
  McpApprovalDecisionSchema,
  McpInvokeInputSchema,
  SearchPostBodySchema,
  TelemetryRecordInputSchema,
} from "./schemas";

interface CachedIdempotentResponse {
  readonly status: number;
  readonly body: unknown;
}

const idempotencyStore = new Map<string, CachedIdempotentResponse>();

function jsonNoStore(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorJson(code: string, error: string, status: number, retryable = false): Response {
  return jsonNoStore(
    {
      ok: false,
      code,
      error,
      retryable,
      correlation_id: crypto.randomUUID(),
    },
    status
  );
}

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

function rolesForMethod(method: string, patchRequiresAdmin = false): readonly FmgMakeRole[] {
  if (method === "GET") return READ_ROLES;
  if (method === "DELETE" || (patchRequiresAdmin && method === "PATCH")) return ADMIN_ROLES;
  return WRITE_ROLES;
}

function pickResolver(request: Request, deps: Batch3HandlerDeps) {
  const orgHeader = request.headers.get("x-workspace-org-id")?.trim();
  if (orgHeader && deps.resolvePrincipalForOrg) {
    return deps.resolvePrincipalForOrg(orgHeader);
  }
  return deps.resolvePrincipal;
}

async function withIdempotency(
  request: Request,
  tenantId: string,
  scope: string,
  compute: () => Promise<CachedIdempotentResponse>
): Promise<Response> {
  const key = request.headers.get("idempotency-key")?.trim();
  if (!key) {
    const res = await compute();
    return jsonNoStore(res.body, res.status);
  }
  const cacheKey = `${tenantId}:${scope}:${key}`;
  const cached = idempotencyStore.get(cacheKey);
  if (cached) {
    return jsonNoStore(cached.body, cached.status, { "x-idempotency-replay": "true" });
  }
  const res = await compute();
  if (res.status >= 200 && res.status < 300) {
    idempotencyStore.set(cacheKey, res);
  }
  return jsonNoStore(res.body, res.status);
}

function paginateItems<T extends { readonly id: string }>(
  items: readonly T[],
  url: URL
): { items: readonly T[]; nextCursor: string | null } {
  const limitRaw = url.searchParams.get("limit");
  const cursor = url.searchParams.get("cursor")?.trim();
  const limitParsed = limitRaw ? Number.parseInt(limitRaw, 10) : Number.NaN;
  const limit = Number.isFinite(limitParsed) && limitParsed > 0 ? Math.min(100, limitParsed) : 50;
  const filtered = cursor ? items.filter((item) => item.id > cursor) : items;
  const page = filtered.slice(0, limit);
  const nextCursor = filtered.length > limit ? (page[page.length - 1]?.id ?? null) : null;
  return { items: page, nextCursor };
}

async function readJsonBody(
  request: Request
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    return { ok: true, data: await request.json() };
  } catch {
    return {
      ok: false,
      response: errorJson("INVALID_JSON", "Request body must be valid JSON", 400),
    };
  }
}

async function handleTelemetryWrite(
  request: Request,
  tenantId: string,
  method: string,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (method === "POST") {
    const parsed = TelemetryRecordInputSchema.safeParse(body.data);
    if (!parsed.success) {
      return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    return withIdempotency(request, tenantId, "f11-telemetry", async () => {
      const result = await deps.services.telemetry.ingestTrace(tenantId, parsed.data);
      return { status: 201, body: { ok: true, feature: "R22-F11", contract: "OWN-14", data: result } };
    });
  }
  const parsed = DegradedToggleSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  deps.services.telemetry.setDegraded(tenantId, parsed.data.degraded);
  return jsonNoStore({ ok: true, tenantId, degraded: parsed.data.degraded }, 200);
}

export async function handleTelemetryRequest(request: Request, deps: Batch3HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") {
    const id = url.searchParams.get("id")?.trim();
    if (id) {
      const item = await deps.services.telemetry.getTraceById(auth.principal.tenantId, id);
      if (!item) return errorJson("NOT_FOUND", "Telemetry trace not found.", 404);
      return jsonNoStore({ ok: true, feature: "R22-F11", item }, 200);
    }
    const summary = await deps.services.telemetry.getSummary(
      auth.principal.tenantId,
      url.searchParams.get("serviceName") ?? undefined
    );
    const page = paginateItems(summary.records, url);
    return jsonNoStore(
      {
        ok: true,
        feature: "R22-F11",
        contract: "OWN-14",
        data: { ...summary, records: page.items, nextCursor: page.nextCursor },
        items: page.items,
        nextCursor: page.nextCursor,
      },
      200
    );
  }
  if (method === "POST" || method === "PATCH") {
    return handleTelemetryWrite(request, auth.principal.tenantId, method, deps);
  }
  if (method === "DELETE") {
    const traceId = url.searchParams.get("traceId") ?? url.searchParams.get("id");
    if (!traceId) {
      return errorJson("MISSING_TRACE_ID", "traceId query parameter is required", 400);
    }
    const deleted = await deps.services.telemetry.deleteTrace(auth.principal.tenantId, traceId);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleMcpPost(request: Request, tenantId: string, deps: Batch3HandlerDeps): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = McpInvokeInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  try {
    return await withIdempotency(request, tenantId, "f12-mcp", async () => {
      const result = await deps.services.mcpServer.invokeTool(tenantId, parsed.data);
      return { status: 201, body: { ok: true, feature: "R22-F12", contract: "OWN-20", data: result } };
    });
  } catch (error) {
    if (error instanceof McpPolicyError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

async function handleMcpPatch(
  request: Request,
  tenantId: string,
  actorId: string,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const toggle = DegradedToggleSchema.safeParse(body.data);
  if (toggle.success) {
    deps.services.mcpServer.setDegraded(tenantId, toggle.data.degraded);
    return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
  }
  const parsed = McpApprovalDecisionSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  try {
    const updated = await deps.services.mcpServer.decideApproval(tenantId, actorId, parsed.data);
    return jsonNoStore({ ok: true, feature: "R22-F12", data: updated }, 200);
  } catch (error) {
    if (error instanceof McpPolicyError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

async function handleMcpGet(
  url: URL,
  principal: { tenantId: string; roles: readonly string[] },
  deps: Batch3HandlerDeps
): Promise<Response> {
  const toolName = url.searchParams.get("issueTokenFor");
  if (toolName) {
    const canMint = principal.roles.some((r) => r === "editor" || r === "admin" || r === "owner");
    if (!canMint) {
      return errorJson("FORBIDDEN_ROLE", "Insufficient role to mint MCP capability tokens.", 403);
    }
    const capabilityToken = await deps.services.mcpServer.issueCapabilityToken(principal.tenantId, toolName);
    return jsonNoStore({ ok: true, feature: "R22-F12", toolName, capabilityToken }, 200);
  }
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.mcpServer.getInvocationById(principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "MCP invocation not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F12", item }, 200);
  }
  const data = await deps.services.mcpServer.listInvocations(
    principal.tenantId,
    url.searchParams.get("status") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F12",
      contract: "OWN-20",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

export async function handleMcpServerRequest(request: Request, deps: Batch3HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method, true),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleMcpGet(url, auth.principal, deps);
  if (method === "POST") return handleMcpPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH")
    return handleMcpPatch(request, auth.principal.tenantId, auth.principal.actorId, deps);
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.mcpServer.deleteInvocation(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleCloudEventsPost(
  request: Request,
  tenantId: string,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = CloudEventEnqueueSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  return withIdempotency(request, tenantId, "f13-cloudevents", async () => {
    const result = await deps.services.cloudEvents.enqueue(tenantId, parsed.data);
    return {
      status: result.deduplicated ? 200 : 201,
      body: { ok: true, feature: "R22-F13", contract: "OWN-05", data: result },
    };
  });
}

async function handleCloudEventsPatch(
  request: Request,
  tenantId: string,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const toggle = DegradedToggleSchema.safeParse(body.data);
  if (toggle.success) {
    deps.services.cloudEvents.setDegraded(tenantId, toggle.data.degraded);
    return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
  }
  const parsed = CloudEventTransitionSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  try {
    const updated = await deps.services.cloudEvents.transition(tenantId, parsed.data);
    return jsonNoStore({ ok: true, feature: "R22-F13", data: updated }, 200);
  } catch (error) {
    if (error instanceof CloudEventBridgeError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleCloudEventsBridgeRequest(
  request: Request,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") {
    const id = url.searchParams.get("id")?.trim();
    if (id) {
      const item = await deps.services.cloudEvents.getOutboxById(auth.principal.tenantId, id);
      if (!item) return errorJson("NOT_FOUND", "Outbox record not found.", 404);
      return jsonNoStore({ ok: true, feature: "R22-F13", item }, 200);
    }
    const data = await deps.services.cloudEvents.listOutbox(
      auth.principal.tenantId,
      url.searchParams.get("status") ?? undefined
    );
    const page = paginateItems(data.records, url);
    return jsonNoStore(
      {
        ok: true,
        feature: "R22-F13",
        contract: "OWN-05",
        data: { ...data, records: page.items, nextCursor: page.nextCursor },
        items: page.items,
        nextCursor: page.nextCursor,
      },
      200
    );
  }
  if (method === "POST") return handleCloudEventsPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") return handleCloudEventsPatch(request, auth.principal.tenantId, deps);
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.cloudEvents.deleteOutbox(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleHybridSearchWrite(
  request: Request,
  tenantId: string,
  method: string,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (method === "POST") {
    const parsed = SearchPostBodySchema.safeParse(body.data);
    if (!parsed.success) {
      return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    if (parsed.data.action === "index") {
      return withIdempotency(request, tenantId, "f14-search-index", async () => {
        const result = await deps.services.hybridSearch.indexDocument(tenantId, parsed.data);
        return { status: 201, body: { ok: true, feature: "R22-F14", contract: "OWN-07", data: result } };
      });
    }
    const result = await deps.services.hybridSearch.hybridSearch(tenantId, parsed.data);
    return jsonNoStore({ ok: true, feature: "R22-F14", contract: "OWN-07", data: result }, 200);
  }
  const parsed = DegradedToggleSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  deps.services.hybridSearch.setDegraded(tenantId, parsed.data.degraded);
  return jsonNoStore({ ok: true, tenantId, degraded: parsed.data.degraded }, 200);
}

export async function handleHybridSearchRequest(
  request: Request,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") {
    const id = url.searchParams.get("id")?.trim();
    if (id) {
      const item = await deps.services.hybridSearch.getDocumentById(auth.principal.tenantId, id);
      if (!item) return errorJson("NOT_FOUND", "Search document not found.", 404);
      return jsonNoStore({ ok: true, feature: "R22-F14", item }, 200);
    }
    const data = await deps.services.hybridSearch.listCheckpoints(auth.principal.tenantId);
    const page = paginateItems(data.checkpoints, url);
    return jsonNoStore(
      {
        ok: true,
        feature: "R22-F14",
        contract: "OWN-07",
        data: { ...data, checkpoints: page.items, nextCursor: page.nextCursor },
        items: page.items,
        nextCursor: page.nextCursor,
      },
      200
    );
  }
  if (method === "POST" || method === "PATCH") {
    return handleHybridSearchWrite(request, auth.principal.tenantId, method, deps);
  }
  if (method === "DELETE") {
    const indexName = url.searchParams.get("indexName");
    const externalDocId = url.searchParams.get("externalDocId");
    if (!indexName || !externalDocId) {
      return errorJson("MISSING_PARAMS", "indexName and externalDocId query parameters are required", 400);
    }
    const deleted = await deps.services.hybridSearch.deleteDocument(
      auth.principal.tenantId,
      indexName,
      externalDocId
    );
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleCiSuiteWrite(
  request: Request,
  tenantId: string,
  method: string,
  deps: Batch3HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (method === "POST") {
    const parsed = CiQualityRunSchema.safeParse(body.data);
    if (!parsed.success) {
      return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    return withIdempotency(request, tenantId, "f15-ci", async () => {
      const result = await deps.services.ciSuite.runQualitySuite(tenantId, parsed.data);
      return { status: 201, body: { ok: true, feature: "R22-F15", contract: "Core-Unique", data: result } };
    });
  }
  const parsed = DegradedToggleSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  deps.services.ciSuite.setDegraded(tenantId, parsed.data.degraded);
  return jsonNoStore({ ok: true, tenantId, degraded: parsed.data.degraded }, 200);
}

export async function handleCiSuiteRequest(request: Request, deps: Batch3HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") {
    const id = url.searchParams.get("id")?.trim();
    if (id) {
      const item = await deps.services.ciSuite.getSnapshotById(auth.principal.tenantId, id);
      if (!item) return errorJson("NOT_FOUND", "CI snapshot not found.", 404);
      return jsonNoStore({ ok: true, feature: "R22-F15", item }, 200);
    }
    const data = await deps.services.ciSuite.listSnapshots(
      auth.principal.tenantId,
      url.searchParams.get("pipelineRef") ?? undefined
    );
    const page = paginateItems(data.records, url);
    return jsonNoStore(
      {
        ok: true,
        feature: "R22-F15",
        contract: "Core-Unique",
        data: { ...data, records: page.items, nextCursor: page.nextCursor },
        items: page.items,
        nextCursor: page.nextCursor,
      },
      200
    );
  }
  if (method === "POST" || method === "PATCH") {
    return handleCiSuiteWrite(request, auth.principal.tenantId, method, deps);
  }
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.ciSuite.deleteSnapshot(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}
