import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { type Batch5HandlerDeps } from "./auth-resolver";
import { CrdtConflictError } from "./f22-crdt-collab";
import {
  CrdtDeltaSyncSchema,
  DegradedToggleSchema,
  FeatureFlagEvalSchema,
  PdfExportJobCreateSchema,
  PerfBenchmarkInputSchema,
  ReportScheduleCreateSchema,
  ReportScheduleStatusSchema,
} from "./schemas";

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

interface CachedResponse {
  readonly status: number;
  readonly body: unknown;
}

const idempotencyCache = new Map<string, CachedResponse>();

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

function errorJson(code: string, message: string, status: number): Response {
  return jsonNoStore({ ok: false, error: { code, message } }, status);
}

function rolesForMethod(method: string, patchRequiresAdmin = false): readonly FmgMakeRole[] {
  if (method === "GET") return READ_ROLES;
  if (method === "DELETE" || (patchRequiresAdmin && method === "PATCH")) return ADMIN_ROLES;
  return WRITE_ROLES;
}

function pickResolver(request: Request, deps: Batch5HandlerDeps): PrincipalResolver {
  const requestedOrgId = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  if (deps.resolvePrincipalForOrg) {
    return deps.resolvePrincipalForOrg(requestedOrgId);
  }
  return deps.resolvePrincipal;
}

function paginateItems<T>(items: readonly T[], url: URL): { items: T[]; nextCursor: string | null } {
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
  const cursorRaw = Number.parseInt(url.searchParams.get("cursor") ?? "0", 10);
  const offset = Number.isFinite(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0;
  const slice = items.slice(offset, offset + limit);
  const nextCursor = offset + limit < items.length ? String(offset + limit) : null;
  return { items: [...slice], nextCursor };
}

async function withIdempotency(
  request: Request,
  tenantId: string,
  scope: string,
  run: () => Promise<CachedResponse>
): Promise<Response> {
  const key = request.headers.get("idempotency-key")?.trim();
  if (!key) {
    const result = await run();
    return jsonNoStore(result.body, result.status);
  }
  const cacheKey = `${tenantId}:${scope}:${key}`;
  const cached = idempotencyCache.get(cacheKey);
  if (cached) {
    return jsonNoStore(cached.body, cached.status, { "x-idempotency-replay": "true" });
  }
  const result = await run();
  if (result.status >= 200 && result.status < 300) {
    idempotencyCache.set(cacheKey, result);
  }
  return jsonNoStore(result.body, result.status);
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

async function handleDegradedToggle(
  request: Request,
  tenantId: string,
  setter: (tenant: string, degraded: boolean) => void
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = DegradedToggleSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  setter(tenantId, parsed.data.degraded);
  return jsonNoStore({ ok: true, tenantId, degraded: parsed.data.degraded }, 200);
}

async function handleEdgePerfGet(url: URL, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.edgePerf.getBenchmarkById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Performance benchmark not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F21", item }, 200);
  }
  const data = await deps.services.edgePerf.listBenchmarks(
    tenantId,
    url.searchParams.get("cacheKey") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F21",
      contract: "Core-Unique",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleEdgePerfPost(
  request: Request,
  tenantId: string,
  deps: Batch5HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = PerfBenchmarkInputSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  return withIdempotency(request, tenantId, "f21-edge-perf", async () => {
    const result = await deps.services.edgePerf.recordBenchmark(tenantId, parsed.data);
    return { status: 201, body: { ok: true, feature: "R22-F21", contract: "Core-Unique", data: result } };
  });
}

export async function handleEdgePerfRequest(request: Request, deps: Batch5HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleEdgePerfGet(url, auth.principal.tenantId, deps);
  if (method === "POST") return handleEdgePerfPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") {
    return handleDegradedToggle(request, auth.principal.tenantId, (t, d) =>
      deps.services.edgePerf.setDegraded(t, d)
    );
  }
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.edgePerf.deleteBenchmark(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleCrdtGet(url: URL, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim() || url.searchParams.get("documentId")?.trim();
  if (id) {
    const item = await deps.services.crdtCollab.getDocumentById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "CRDT document snapshot not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F22", item }, 200);
  }
  const data = await deps.services.crdtCollab.listSnapshots(tenantId);
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F22",
      contract: "OWN-06",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleCrdtPost(
  request: Request,
  tenantId: string,
  deps: Batch5HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = CrdtDeltaSyncSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  try {
    return await withIdempotency(request, tenantId, "f22-crdt", async () => {
      const result = await deps.services.crdtCollab.syncDelta(tenantId, parsed.data);
      return { status: 201, body: { ok: true, feature: "R22-F22", contract: "OWN-06", data: result } };
    });
  } catch (error) {
    if (error instanceof CrdtConflictError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleCrdtCollabRequest(request: Request, deps: Batch5HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleCrdtGet(url, auth.principal.tenantId, deps);
  if (method === "POST") return handleCrdtPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") {
    return handleDegradedToggle(request, auth.principal.tenantId, (t, d) =>
      deps.services.crdtCollab.setDegraded(t, d)
    );
  }
  if (method === "DELETE") {
    const documentId = url.searchParams.get("documentId");
    if (!documentId) {
      return errorJson("MISSING_DOCUMENT_ID", "documentId query parameter is required", 400);
    }
    const deleted = await deps.services.crdtCollab.deleteSnapshot(auth.principal.tenantId, documentId);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleBiGet(url: URL, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.biDashboards.getDashboardById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "BI report schedule not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F23", item }, 200);
  }
  const data = await deps.services.biDashboards.listSchedules(
    tenantId,
    url.searchParams.get("dashboardId") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F23",
      contract: "OWN-15",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleBiPost(request: Request, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = ReportScheduleCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  return withIdempotency(request, tenantId, "f23-bi-dashboards", async () => {
    const result = await deps.services.biDashboards.createScheduleWithEmbedToken(tenantId, parsed.data);
    return { status: 201, body: { ok: true, feature: "R22-F23", contract: "OWN-15", data: result } };
  });
}

async function handleBiPatch(request: Request, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const toggle = DegradedToggleSchema.safeParse(body.data);
  if (toggle.success) {
    deps.services.biDashboards.setDegraded(tenantId, toggle.data.degraded);
    return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
  }
  const parsed = ReportScheduleStatusSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  const updated = await deps.services.biDashboards.updateStatus(
    tenantId,
    parsed.data.scheduleId,
    parsed.data.status
  );
  if (!updated) {
    return errorJson("SCHEDULE_NOT_FOUND", "Report schedule not found", 404);
  }
  return jsonNoStore({ ok: true, feature: "R22-F23", data: updated }, 200);
}

export async function handleBiDashboardsRequest(
  request: Request,
  deps: Batch5HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method, true),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleBiGet(url, auth.principal.tenantId, deps);
  if (method === "POST") return handleBiPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") return handleBiPatch(request, auth.principal.tenantId, deps);
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.biDashboards.deleteSchedule(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handlePdfGet(url: URL, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.pdfExport.getExportById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "PDF export job not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F24", item }, 200);
  }
  const data = await deps.services.pdfExport.listJobs(
    tenantId,
    url.searchParams.get("templateId") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F24",
      contract: "OWN-01",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handlePdfPost(request: Request, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = PdfExportJobCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  return withIdempotency(request, tenantId, "f24-pdf-export", async () => {
    const result = await deps.services.pdfExport.renderBrandedExport(tenantId, parsed.data);
    return { status: 201, body: { ok: true, feature: "R22-F24", contract: "OWN-01", data: result } };
  });
}

export async function handlePdfExportRequest(request: Request, deps: Batch5HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handlePdfGet(url, auth.principal.tenantId, deps);
  if (method === "POST") return handlePdfPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") {
    return handleDegradedToggle(request, auth.principal.tenantId, (t, d) =>
      deps.services.pdfExport.setDegraded(t, d)
    );
  }
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.pdfExport.deleteJob(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleFeatureFlagsGet(url: URL, tenantId: string, deps: Batch5HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.featureFlags.getFlagById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Feature flag assignment not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F25", item }, 200);
  }
  const data = await deps.services.featureFlags.listAssignments(
    tenantId,
    url.searchParams.get("flagKey") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F25",
      contract: "OWN-14",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleFeatureFlagsPost(
  request: Request,
  tenantId: string,
  deps: Batch5HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = FeatureFlagEvalSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  return withIdempotency(request, tenantId, "f25-feature-flags", async () => {
    const result = await deps.services.featureFlags.evaluateFlag(tenantId, parsed.data);
    return { status: 201, body: { ok: true, feature: "R22-F25", contract: "OWN-14", data: result } };
  });
}

export async function handleFeatureFlagsRequest(
  request: Request,
  deps: Batch5HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleFeatureFlagsGet(url, auth.principal.tenantId, deps);
  if (method === "POST") return handleFeatureFlagsPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") {
    return handleDegradedToggle(request, auth.principal.tenantId, (t, d) =>
      deps.services.featureFlags.setDegraded(t, d)
    );
  }
  if (method === "DELETE") {
    const flagKey = url.searchParams.get("flagKey");
    const subjectId = url.searchParams.get("subjectId");
    if (!flagKey || !subjectId) {
      return errorJson("MISSING_PARAMS", "flagKey and subjectId query parameters are required", 400);
    }
    const deleted = await deps.services.featureFlags.deleteAssignment(
      auth.principal.tenantId,
      flagKey,
      subjectId
    );
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}
