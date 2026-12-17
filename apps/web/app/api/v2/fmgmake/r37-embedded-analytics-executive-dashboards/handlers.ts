import {
  type ActorContext,
  BiEmbedError,
  BiEmbeddedAnalyticsService,
  type BiEngineHealthStatus,
  type RebacRole,
  type ReportFormat,
  type ScheduleStatus,
  type SnapshotKpi,
} from "../../../../../../../analytics/bi/index";

let defaultService = new BiEmbeddedAnalyticsService();

export function getBiService(): BiEmbeddedAnalyticsService {
  return defaultService;
}

export function resetBiService(): BiEmbeddedAnalyticsService {
  defaultService = new BiEmbeddedAnalyticsService();
  return defaultService;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" ? val : null;
}

function getOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const val = record[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function getStringArray(record: Record<string, unknown>, key: string): string[] | null {
  const val = record[key];
  if (!Array.isArray(val)) {
    return null;
  }
  const items: string[] = [];
  for (const entry of val) {
    if (typeof entry !== "string") {
      return null;
    }
    items.push(entry);
  }
  return items;
}

function getOptionalStringMap(
  record: Record<string, unknown>,
  key: string
): Readonly<Record<string, string>> | undefined {
  const val = record[key];
  if (!isPlainRecord(val)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function isRebacRole(value: string): value is RebacRole {
  return (
    value === "executive_viewer" ||
    value === "bi_admin" ||
    value === "dashboard_scheduler" ||
    value === "analyst"
  );
}

function parseRoles(rawRoles: readonly string[]): RebacRole[] {
  const parsed: RebacRole[] = [];
  for (const role of rawRoles) {
    if (isRebacRole(role)) {
      parsed.push(role);
    }
  }
  return parsed;
}

function parseActorFromBody(body: Record<string, unknown>): ActorContext | null {
  const rawActor = body["actor"];
  if (!isPlainRecord(rawActor)) {
    return null;
  }
  const tenantId = getString(rawActor, "tenantId");
  const actorId = getString(rawActor, "actorId");
  const rawRoles = getStringArray(rawActor, "roles");
  if (tenantId === null || actorId === null || rawRoles === null) {
    return null;
  }
  const allowedDashboardIds = getStringArray(rawActor, "allowedDashboardIds");
  return {
    tenantId,
    actorId,
    roles: parseRoles(rawRoles),
    allowedDashboardIds: allowedDashboardIds ?? undefined,
  };
}

function parseActorFromHeaders(request: Request): ActorContext | null {
  const tenantId = request.headers.get("x-tenant-id");
  const actorId = request.headers.get("x-actor-id");
  const rolesHeader = request.headers.get("x-actor-roles");
  if (!tenantId || !actorId || !rolesHeader) {
    return null;
  }
  const rawRoles = rolesHeader
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return {
    tenantId,
    actorId,
    roles: parseRoles(rawRoles),
  };
}

function parseReportFormat(value: string | null): ReportFormat | null {
  if (value === "pdf" || value === "csv" || value === "xlsx" || value === "snapshot_json") {
    return value;
  }
  return null;
}

function parseScheduleStatus(value: string | null): ScheduleStatus | null {
  if (value === "active" || value === "paused" || value === "archived") {
    return value;
  }
  return null;
}

function parseEngineHealth(value: string | null): BiEngineHealthStatus | null {
  if (value === "healthy" || value === "degraded") {
    return value;
  }
  return null;
}

function parseSnapshotKpis(raw: unknown): SnapshotKpi[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const kpis: SnapshotKpi[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      return null;
    }
    const key = getString(item, "key");
    const label = getString(item, "label");
    const unit = getString(item, "unit");
    const value = getOptionalNumber(item, "value");
    if (!key || !label || !unit || value === undefined) {
      return null;
    }
    kpis.push({ key, label, value, unit });
  }
  return kpis;
}

function mapErrorResponse(error: unknown): Response {
  if (error instanceof BiEmbedError) {
    return jsonResponse({ error: { code: error.code, message: error.message } }, error.statusCode);
  }
  return jsonResponse({ error: { code: "INTERNAL_ERROR", message: "Unexpected server error" } }, 500);
}

function handleMintJwtAction(body: Record<string, unknown>, service: BiEmbeddedAnalyticsService): Response {
  const actor = parseActorFromBody(body);
  const dashboardId = getString(body, "dashboardId");
  if (!actor || !dashboardId) {
    return jsonResponse(
      { error: { code: "INVALID_INPUT", message: "actor and dashboardId are required" } },
      400
    );
  }
  const result = service.mintEmbedJwt({
    actor,
    dashboardId,
    ttlSeconds: getOptionalNumber(body, "ttlSeconds"),
    rowFilters: getOptionalStringMap(body, "rowFilters"),
    workspaceScope: getString(body, "workspaceScope") ?? undefined,
    nowSeconds: getOptionalNumber(body, "nowSeconds"),
  });
  return jsonResponse({ data: result }, 201);
}

function handleVerifyJwtAction(body: Record<string, unknown>, service: BiEmbeddedAnalyticsService): Response {
  const token = getString(body, "token");
  const expectedTenantId = getString(body, "expectedTenantId");
  if (!token || !expectedTenantId) {
    return jsonResponse(
      {
        error: {
          code: "INVALID_INPUT",
          message: "token and expectedTenantId are required",
        },
      },
      400
    );
  }
  const result = service.verifyEmbedJwt({
    token,
    expectedTenantId,
    expectedDashboardId: getString(body, "expectedDashboardId") ?? undefined,
    expectedIssuer: getString(body, "expectedIssuer") ?? undefined,
    expectedAudience: getString(body, "expectedAudience") ?? undefined,
    nowSeconds: getOptionalNumber(body, "nowSeconds"),
  });
  return jsonResponse({ data: result }, result.valid ? 200 : 401);
}

function handleRenderDashboardAction(
  body: Record<string, unknown>,
  service: BiEmbeddedAnalyticsService
): Response {
  const actor = parseActorFromBody(body);
  const dashboardId = getString(body, "dashboardId");
  if (!actor || !dashboardId) {
    return jsonResponse(
      { error: { code: "INVALID_INPUT", message: "actor and dashboardId are required" } },
      400
    );
  }
  const result = service.renderExecutiveDashboard({
    actor,
    dashboardId,
    ttlSeconds: getOptionalNumber(body, "ttlSeconds"),
    rowFilters: getOptionalStringMap(body, "rowFilters"),
    workspaceScope: getString(body, "workspaceScope") ?? undefined,
    simulatedRenderMs: getOptionalNumber(body, "simulatedRenderMs"),
    nowSeconds: getOptionalNumber(body, "nowSeconds"),
  });
  return jsonResponse({ data: result }, 200);
}

function handleCreateScheduleAction(
  body: Record<string, unknown>,
  service: BiEmbeddedAnalyticsService
): Response {
  const actor = parseActorFromBody(body);
  const dashboardId = getString(body, "dashboardId");
  const name = getString(body, "name");
  const cronExpression = getString(body, "cronExpression");
  const format = parseReportFormat(getString(body, "format"));
  const recipients = getStringArray(body, "recipients");

  if (!actor || !dashboardId || !name || !cronExpression || !format || !recipients) {
    return jsonResponse(
      {
        error: {
          code: "INVALID_INPUT",
          message: "actor, dashboardId, name, cronExpression, format, and recipients are required",
        },
      },
      400
    );
  }

  const created = service.createReportSchedule({
    actor,
    dashboardId,
    name,
    cronExpression,
    timezone: getString(body, "timezone") ?? undefined,
    format,
    recipients,
    nextRunAtIso: getString(body, "nextRunAtIso") ?? null,
  });
  return jsonResponse({ data: created }, 201);
}

function handleUpdateScheduleStatusAction(
  body: Record<string, unknown>,
  service: BiEmbeddedAnalyticsService
): Response {
  const actor = parseActorFromBody(body);
  const scheduleId = getString(body, "scheduleId");
  const status = parseScheduleStatus(getString(body, "status"));
  if (!actor || !scheduleId || !status) {
    return jsonResponse(
      {
        error: {
          code: "INVALID_INPUT",
          message: "actor, scheduleId, and valid status are required",
        },
      },
      400
    );
  }
  const updated = service.updateReportScheduleStatus({
    actor,
    scheduleId,
    status,
  });
  return jsonResponse({ data: updated }, 200);
}

function handleCacheSnapshotAction(
  body: Record<string, unknown>,
  service: BiEmbeddedAnalyticsService
): Response {
  const actor = parseActorFromBody(body);
  const dashboardId = getString(body, "dashboardId");
  const kpis = parseSnapshotKpis(body["kpis"]);
  if (!actor || !dashboardId || !kpis) {
    return jsonResponse(
      {
        error: {
          code: "INVALID_INPUT",
          message: "actor, dashboardId, and valid kpis array are required",
        },
      },
      400
    );
  }
  const snapshot = service.cacheDashboardSnapshot({
    actor,
    dashboardId,
    capturedAtIso: getString(body, "capturedAtIso") ?? undefined,
    staleAfterSeconds: getOptionalNumber(body, "staleAfterSeconds"),
    kpis,
  });
  return jsonResponse({ data: snapshot }, 201);
}

function handleSetEngineHealthAction(
  body: Record<string, unknown>,
  service: BiEmbeddedAnalyticsService
): Response {
  const status = parseEngineHealth(getString(body, "status"));
  if (!status) {
    return jsonResponse(
      {
        error: {
          code: "INVALID_INPUT",
          message: "status must be 'healthy' or 'degraded'",
        },
      },
      400
    );
  }
  return jsonResponse({ data: { engineHealth: service.setEngineHealth(status) } }, 200);
}

function dispatchPostAction(
  action: string,
  body: Record<string, unknown>,
  service: BiEmbeddedAnalyticsService
): Response {
  switch (action) {
    case "mint_jwt":
      return handleMintJwtAction(body, service);
    case "verify_jwt":
      return handleVerifyJwtAction(body, service);
    case "render_dashboard":
      return handleRenderDashboardAction(body, service);
    case "create_schedule":
      return handleCreateScheduleAction(body, service);
    case "update_schedule_status":
      return handleUpdateScheduleStatusAction(body, service);
    case "cache_snapshot":
      return handleCacheSnapshotAction(body, service);
    case "set_engine_health":
      return handleSetEngineHealthAction(body, service);
    default:
      return jsonResponse(
        { error: { code: "INVALID_INPUT", message: `Unsupported action: ${action}` } },
        400
      );
  }
}

export async function handleGet(
  request: Request,
  service: BiEmbeddedAnalyticsService = defaultService
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const view = url.searchParams.get("view") ?? "metadata";

    if (view === "metadata") {
      return jsonResponse({ data: service.getMetadata() }, 200);
    }
    if (view === "sla") {
      return jsonResponse({ data: service.getSlaSummary() }, 200);
    }
    if (view === "events") {
      const tenantId = request.headers.get("x-tenant-id") ?? undefined;
      return jsonResponse({ data: service.listCloudEvents(tenantId) }, 200);
    }
    if (view === "schedules") {
      const actor = parseActorFromHeaders(request);
      if (!actor) {
        return jsonResponse(
          {
            error: {
              code: "UNAUTHORIZED_TENANT",
              message: "x-tenant-id, x-actor-id, and x-actor-roles headers are required",
            },
          },
          401
        );
      }
      const dashboardId = url.searchParams.get("dashboardId") ?? undefined;
      return jsonResponse({ data: service.listReportSchedules(actor, dashboardId) }, 200);
    }

    return jsonResponse({ error: { code: "INVALID_INPUT", message: `Unsupported view: ${view}` } }, 400);
  } catch (error) {
    return mapErrorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: BiEmbeddedAnalyticsService = defaultService
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      { error: { code: "INVALID_INPUT", message: "Request body must be valid JSON" } },
      400
    );
  }

  if (!isPlainRecord(rawBody)) {
    return jsonResponse(
      { error: { code: "INVALID_INPUT", message: "Request body must be a JSON object" } },
      400
    );
  }

  const action = getString(rawBody, "action");
  if (!action) {
    return jsonResponse({ error: { code: "INVALID_INPUT", message: "action field is required" } }, 400);
  }

  try {
    return dispatchPostAction(action, rawBody, service);
  } catch (error) {
    return mapErrorResponse(error);
  }
}
