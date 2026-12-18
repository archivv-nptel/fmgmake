import {
  type AssigneeActor,
  type AssigneeRole,
  ClosedLoopServiceError,
  ClosedLoopTicketSlaService,
  type SurveyType,
  type TicketStatus,
} from "../../../../../../../core/closed-loop-ticket-sla";

const sharedService = new ClosedLoopTicketSlaService();

export function resetClosedLoopService(): void {
  sharedService.reset();
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", `Field '${field}' must be a non-empty string.`, 400);
  }
  return value.trim();
}

function readOptionalString(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ClosedLoopServiceError(
      "VALIDATION_ERROR",
      `Field '${field}' must be a string when provided.`,
      400
    );
  }
  return value;
}

function readRequiredNumber(record: Record<string, unknown>, field: string): number {
  const value = record[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", `Field '${field}' must be a finite number.`, 400);
  }
  return value;
}

function readOptionalBoolean(record: Record<string, unknown>, field: string): boolean {
  const value = record[field];
  if (value === undefined) {
    return false;
  }
  if (typeof value !== "boolean") {
    throw new ClosedLoopServiceError(
      "VALIDATION_ERROR",
      `Field '${field}' must be a boolean when provided.`,
      400
    );
  }
  return value;
}

function isSurveyType(value: string): value is SurveyType {
  return value === "nps" || value === "csat";
}

function isTicketStatus(value: string): value is TicketStatus {
  switch (value) {
    case "open":
    case "in_progress":
    case "resolved":
    case "re_survey_sent":
    case "rescued":
    case "unrescued":
      return true;
    default:
      return false;
  }
}

function isAssigneeRole(value: string): value is AssigneeRole {
  switch (value) {
    case "support_agent":
    case "ticket_owner":
    case "team_lead":
    case "admin":
    case "viewer":
      return true;
    default:
      return false;
  }
}

function parseAssignee(value: unknown, defaultTenantId: string): AssigneeActor {
  if (!isRecord(value)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Actor or assignee must be an object.", 400);
  }
  const actorId = readRequiredString(value, "actorId");
  const roleRaw = readRequiredString(value, "role");
  if (!isAssigneeRole(roleRaw)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", `Unsupported assignee role '${roleRaw}'.`, 400);
  }
  const tenantId = readOptionalString(value, "tenantId")?.trim() || defaultTenantId;
  const displayName = readOptionalString(value, "displayName");
  return { actorId, tenantId, role: roleRaw, displayName };
}

function extractTenantId(request: Request): string {
  const tenantId = request.headers.get("x-tenant-id")?.trim();
  if (!tenantId) {
    throw new ClosedLoopServiceError("UNAUTHORIZED", "Missing required 'x-tenant-id' header.", 401);
  }
  return tenantId;
}

function assertBodyTenantMatch(headerTenantId: string, body: Record<string, unknown>): void {
  const bodyTenantId = readOptionalString(body, "tenantId")?.trim();
  if (bodyTenantId && bodyTenantId !== headerTenantId) {
    throw new ClosedLoopServiceError(
      "FORBIDDEN",
      "Cross-tenant request body does not match 'x-tenant-id' header.",
      403
    );
  }
}

function handleError(error: unknown): Response {
  if (error instanceof ClosedLoopServiceError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
}

function handleIngestSurvey(tenantId: string, body: Record<string, unknown>): Response {
  const surveyId = readRequiredString(body, "surveyId");
  const customerId = readRequiredString(body, "customerId");
  const surveyTypeRaw = readRequiredString(body, "surveyType");
  if (!isSurveyType(surveyTypeRaw)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Field 'surveyType' must be 'nps' or 'csat'.", 400);
  }
  const score = readRequiredNumber(body, "score");
  const assignee = body.assignee ? parseAssignee(body.assignee, tenantId) : undefined;
  const result = sharedService.ingestSurveyResponse({
    tenantId,
    surveyId,
    customerId,
    customerName: readOptionalString(body, "customerName"),
    surveyType: surveyTypeRaw,
    score,
    comment: readOptionalString(body, "comment"),
    assignee,
    generateReplyDraft: readOptionalBoolean(body, "generateReplyDraft"),
    nowIso: readOptionalString(body, "nowIso"),
  });
  return jsonResponse(result, result.triggered ? 201 : 200);
}

function handleTransitionTicket(tenantId: string, body: Record<string, unknown>): Response {
  const ticketId = readRequiredString(body, "ticketId");
  const targetRaw = readRequiredString(body, "targetStatus");
  if (!isTicketStatus(targetRaw)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", `Unsupported ticket status '${targetRaw}'.`, 400);
  }
  const actor = parseAssignee(body.actor, tenantId);
  const result = sharedService.transitionTicket({
    tenantId,
    ticketId,
    targetStatus: targetRaw,
    actor,
    nowIso: readOptionalString(body, "nowIso"),
  });
  return jsonResponse(result, 200);
}

function handleSendReSurvey(tenantId: string, body: Record<string, unknown>): Response {
  const ticketId = readRequiredString(body, "ticketId");
  const actor = parseAssignee(body.actor, tenantId);
  const result = sharedService.triggerPostResolutionReSurvey(
    tenantId,
    ticketId,
    actor,
    readOptionalString(body, "nowIso")
  );
  return jsonResponse(result, 200);
}

function handleRecordReSurveyResponse(tenantId: string, body: Record<string, unknown>): Response {
  const ticketId = readRequiredString(body, "ticketId");
  const score = readRequiredNumber(body, "score");
  const result = sharedService.recordReSurveyResponse({
    tenantId,
    ticketId,
    score,
    nowIso: readOptionalString(body, "nowIso"),
  });
  return jsonResponse(result, 200);
}

function handleCheckSlaBreaches(tenantId: string, body: Record<string, unknown>): Response {
  const result = sharedService.detectSlaBreaches(tenantId, readOptionalString(body, "nowIso"));
  return jsonResponse(result, 200);
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Request body must be valid JSON.", 400);
  }
  if (!isRecord(parsed)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Request body must be a JSON object.", 400);
  }
  return parsed;
}

export async function GET(request: Request): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    const url = new URL(request.url);
    const ticketId = url.searchParams.get("ticketId")?.trim();
    if (ticketId) {
      return jsonResponse({ ticket: sharedService.getTicket(tenantId, ticketId) });
    }

    const statusParam = url.searchParams.get("status")?.trim();
    let statusFilter: TicketStatus | undefined;
    if (statusParam) {
      if (!isTicketStatus(statusParam)) {
        throw new ClosedLoopServiceError("VALIDATION_ERROR", `Invalid status filter '${statusParam}'.`, 400);
      }
      statusFilter = statusParam;
    }

    const view = url.searchParams.get("view")?.trim() || "overview";
    switch (view) {
      case "metrics":
        return jsonResponse({ metrics: sharedService.computeRescueMetrics(tenantId) });
      case "webhooks":
        return jsonResponse({ webhooks: sharedService.listWebhooks(tenantId) });
      case "notifications":
        return jsonResponse({ notifications: sharedService.listNotifications(tenantId) });
      case "tickets":
        return jsonResponse({
          tickets: sharedService.listTickets(tenantId, statusFilter),
        });
      case "overview":
        return jsonResponse({
          tenantId,
          tickets: sharedService.listTickets(tenantId, statusFilter),
          metrics: sharedService.computeRescueMetrics(tenantId),
          webhooks: sharedService.listWebhooks(tenantId),
          notifications: sharedService.listNotifications(tenantId),
        });
      default:
        throw new ClosedLoopServiceError("VALIDATION_ERROR", `Unsupported view '${view}'.`, 400);
    }
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    const body = await parseJsonBody(request);
    assertBodyTenantMatch(tenantId, body);
    const action = readRequiredString(body, "action");

    switch (action) {
      case "ingest_survey":
        return handleIngestSurvey(tenantId, body);
      case "transition_ticket":
        return handleTransitionTicket(tenantId, body);
      case "send_resurvey":
        return handleSendReSurvey(tenantId, body);
      case "record_resurvey_response":
        return handleRecordReSurveyResponse(tenantId, body);
      case "check_sla_breaches":
        return handleCheckSlaBreaches(tenantId, body);
      default:
        throw new ClosedLoopServiceError("VALIDATION_ERROR", `Unsupported action '${action}'.`, 400);
    }
  } catch (error) {
    return handleError(error);
  }
}
