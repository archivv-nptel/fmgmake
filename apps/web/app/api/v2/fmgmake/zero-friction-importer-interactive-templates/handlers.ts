import {
  LCP_SLA_THRESHOLD_MS,
  ONBOARDING_CLOUDEVENT_TYPE,
  ONBOARDING_OWNERSHIP,
  ONBOARDING_TABLE_MODEL,
  OnboardingDomainError,
  type OnboardingPersona,
  type TemplateCatalogQuery,
  ZeroFrictionOnboardingService,
  isValidImportSourceFormat,
  isValidOnboardingPersona,
  isValidOnboardingStep,
} from "../../../../../../../ux/onboarding/index";

let defaultService = new ZeroFrictionOnboardingService();

export function getOnboardingService(): ZeroFrictionOnboardingService {
  return defaultService;
}

export function resetOnboardingService(): void {
  defaultService = new ZeroFrictionOnboardingService();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveOrganizationId(request: Request, body?: Record<string, unknown>): string | undefined {
  const fromBody = body ? readOptionalString(body["organizationId"]) : undefined;
  if (fromBody) {
    return fromBody;
  }
  const url = new URL(request.url);
  const fromQuery = readOptionalString(url.searchParams.get("organizationId"));
  if (fromQuery) {
    return fromQuery;
  }
  return readOptionalString(request.headers.get("x-organization-id"));
}

function handleError(error: unknown): Response {
  if (error instanceof OnboardingDomainError) {
    return errorResponse(error.code, error.message, error.statusCode);
  }
  return errorResponse("INTERNAL_ERROR", "Unexpected onboarding service error.", 500);
}

function parsePersonaQuery(url: URL): { persona?: OnboardingPersona; error?: Response } {
  const personaParam = readOptionalString(url.searchParams.get("persona"));
  if (personaParam === undefined) {
    return {};
  }
  if (!isValidOnboardingPersona(personaParam)) {
    return { error: errorResponse("INVALID_INPUT", `Invalid persona filter: ${personaParam}.`, 400) };
  }
  return { persona: personaParam };
}

function handleGetTemplates(url: URL, service: ZeroFrictionOnboardingService): Response {
  const parsed = parsePersonaQuery(url);
  if (parsed.error) {
    return parsed.error;
  }
  const search = readOptionalString(url.searchParams.get("search"));
  const interactiveOnly = url.searchParams.get("interactiveOnly") === "true";
  const query: TemplateCatalogQuery = {
    ...(parsed.persona !== undefined ? { persona: parsed.persona } : {}),
    ...(search !== undefined ? { search } : {}),
    ...(interactiveOnly ? { interactiveOnly: true } : {}),
  };
  return jsonResponse({ templates: service.listTemplates(query) }, 200);
}

function handleGetSessionScoped(
  action: "session" | "lcp_summary",
  url: URL,
  organizationId: string | undefined,
  service: ZeroFrictionOnboardingService
): Response {
  if (!organizationId) {
    return errorResponse("INVALID_INPUT", "organizationId is required.", 400);
  }
  const sessionId = readOptionalString(url.searchParams.get("sessionId"));
  if (!sessionId) {
    return errorResponse("INVALID_INPUT", "sessionId query parameter is required.", 400);
  }
  if (action === "session") {
    return jsonResponse({ session: service.getSession(organizationId, sessionId) }, 200);
  }
  return jsonResponse({ summary: service.getLcpSummary(organizationId, sessionId) }, 200);
}

function handleGetOverview(
  url: URL,
  organizationId: string | undefined,
  service: ZeroFrictionOnboardingService
): Response {
  const parsed = parsePersonaQuery(url);
  if (parsed.error) {
    return parsed.error;
  }
  const templates = service.listTemplates(parsed.persona !== undefined ? { persona: parsed.persona } : {});
  const sessions = organizationId ? service.listSessions(organizationId) : undefined;
  return jsonResponse(
    {
      ownership: ONBOARDING_OWNERSHIP,
      tableModel: ONBOARDING_TABLE_MODEL,
      cloudEventType: ONBOARDING_CLOUDEVENT_TYPE,
      lcpSlaThresholdMs: LCP_SLA_THRESHOLD_MS,
      templates,
      ...(sessions !== undefined ? { sessions } : {}),
    },
    200
  );
}

export async function handleGet(
  request: Request,
  service: ZeroFrictionOnboardingService = getOnboardingService()
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const action = readOptionalString(url.searchParams.get("action")) ?? "overview";
    const organizationId = resolveOrganizationId(request);

    switch (action) {
      case "templates":
        return handleGetTemplates(url, service);
      case "session":
      case "lcp_summary":
        return handleGetSessionScoped(action, url, organizationId, service);
      case "sessions":
        return organizationId
          ? jsonResponse({ sessions: service.listSessions(organizationId) }, 200)
          : errorResponse("INVALID_INPUT", "organizationId is required to list onboarding sessions.", 400);
      case "events":
        return organizationId
          ? jsonResponse({ events: service.getEmittedEvents(organizationId) }, 200)
          : errorResponse("INVALID_INPUT", "organizationId is required to list CloudEvents.", 400);
      case "overview":
        return handleGetOverview(url, organizationId, service);
      default:
        return errorResponse("INVALID_INPUT", `Unsupported GET action: ${action}.`, 400);
    }
  } catch (error) {
    return handleError(error);
  }
}

function handleStartSessionPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: ZeroFrictionOnboardingService
): Response {
  const userId = readOptionalString(rawBody["userId"]);
  const persona = rawBody["persona"];
  if (!userId || !isValidOnboardingPersona(persona)) {
    return errorResponse(
      "INVALID_INPUT",
      "userId and a valid persona are required to start an onboarding session.",
      400
    );
  }
  const sessionId = readOptionalString(rawBody["sessionId"]);
  const idempotencyKey = readOptionalString(rawBody["idempotencyKey"]);
  const session = service.startSession({
    organizationId,
    userId,
    persona,
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  });
  return jsonResponse({ session }, 201);
}

function handleTransitionStepPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: ZeroFrictionOnboardingService
): Response {
  const sessionId = readOptionalString(rawBody["sessionId"]);
  const targetStep = rawBody["targetStep"];
  if (!sessionId || !isValidOnboardingStep(targetStep)) {
    return errorResponse("INVALID_INPUT", "sessionId and a valid targetStep are required.", 400);
  }
  const idempotencyKey = readOptionalString(rawBody["idempotencyKey"]);
  const result = service.transitionStep({
    organizationId,
    sessionId,
    targetStep,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  });
  return jsonResponse(result, 200);
}

function handleImportFormPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: ZeroFrictionOnboardingService
): Response {
  const sessionId = readOptionalString(rawBody["sessionId"]);
  const sourceFormat = rawBody["sourceFormat"];
  if (!sessionId || !isValidImportSourceFormat(sourceFormat)) {
    return errorResponse(
      "INVALID_INPUT",
      "sessionId and a valid sourceFormat (typeform, google_forms, json_schema) are required.",
      400
    );
  }
  const idempotencyKey = readOptionalString(rawBody["idempotencyKey"]);
  const result = service.importForm({
    organizationId,
    sessionId,
    sourceFormat,
    payload: rawBody["payload"],
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  });
  return jsonResponse(result, 200);
}

function handleSelectTemplatePost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: ZeroFrictionOnboardingService
): Response {
  const sessionId = readOptionalString(rawBody["sessionId"]);
  const templateId = readOptionalString(rawBody["templateId"]);
  if (!sessionId || !templateId) {
    return errorResponse("INVALID_INPUT", "sessionId and templateId are required.", 400);
  }
  const idempotencyKey = readOptionalString(rawBody["idempotencyKey"]);
  const result = service.selectTemplate({
    organizationId,
    sessionId,
    templateId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  });
  return jsonResponse(result, 200);
}

function handleRecordLcpPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: ZeroFrictionOnboardingService
): Response {
  const sessionId = readOptionalString(rawBody["sessionId"]);
  const route = readOptionalString(rawBody["route"]);
  const lcpMs = rawBody["lcpMs"];
  if (!sessionId || !route || typeof lcpMs !== "number") {
    return errorResponse("INVALID_INPUT", "sessionId, route, and numeric lcpMs are required.", 400);
  }
  const rawStep = rawBody["step"];
  if (rawStep !== undefined && !isValidOnboardingStep(rawStep)) {
    return errorResponse("INVALID_INPUT", `Invalid onboarding step: ${String(rawStep)}.`, 400);
  }
  const result = service.recordLcpTelemetry({
    organizationId,
    sessionId,
    route,
    lcpMs,
    ...(rawStep !== undefined ? { step: rawStep } : {}),
  });
  return jsonResponse(result, 200);
}

export async function handlePost(
  request: Request,
  service: ZeroFrictionOnboardingService = getOnboardingService()
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse("INVALID_INPUT", "Request body must be valid JSON.", 400);
  }

  if (!isPlainObject(rawBody)) {
    return errorResponse("INVALID_INPUT", "Request body must be a JSON object.", 400);
  }

  const organizationId = resolveOrganizationId(request, rawBody);
  if (!organizationId) {
    return errorResponse(
      "INVALID_INPUT",
      "organizationId is required for tenant-isolated onboarding mutations.",
      400
    );
  }

  const action = readOptionalString(rawBody["action"]);
  if (!action) {
    return errorResponse("INVALID_INPUT", "action field is required.", 400);
  }

  try {
    switch (action) {
      case "start_session":
        return handleStartSessionPost(rawBody, organizationId, service);
      case "transition_step":
        return handleTransitionStepPost(rawBody, organizationId, service);
      case "import_form":
        return handleImportFormPost(rawBody, organizationId, service);
      case "select_template":
        return handleSelectTemplatePost(rawBody, organizationId, service);
      case "record_lcp":
        return handleRecordLcpPost(rawBody, organizationId, service);
      default:
        return errorResponse("INVALID_INPUT", `Unsupported POST action: ${action}.`, 400);
    }
  } catch (error) {
    return handleError(error);
  }
}
