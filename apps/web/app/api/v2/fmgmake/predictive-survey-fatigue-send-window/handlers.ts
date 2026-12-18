import {
  type SurveyFatigueWindowService,
  createSurveyFatigueWindowService,
} from "../../../../../../../core/survey-fatigue-window";

const defaultService = createSurveyFatigueWindowService();

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
  return value;
}

function readRequiredNumber(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`);
  }
  return value;
}

function readOptionalNumber(body: Record<string, unknown>, field: string): number | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`);
  }
  return value;
}

function readOptionalBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`${field} must be a boolean`);
  }
  return value;
}

function readOptionalHours(body: Record<string, unknown>): readonly number[] | undefined {
  const value = body.preferredHours;
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error("preferredHours must be an array of integers");
  }
  const hours: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item)) {
      throw new Error("preferredHours must contain only integers");
    }
    hours.push(item);
  }
  return hours;
}

function handleRecordActivity(body: Record<string, unknown>, service: SurveyFatigueWindowService): Response {
  const event = service.recordActivity({
    tenantId: readRequiredString(body, "tenantId"),
    respondentId: readRequiredString(body, "respondentId"),
    occurredAt: readRequiredString(body, "occurredAt"),
    localHour: readRequiredNumber(body, "localHour"),
    channel: readOptionalString(body, "channel"),
    engagementWeight: readOptionalNumber(body, "engagementWeight"),
  });
  return jsonResponse({ ok: true, event }, 201);
}

function handleRecordSurveySent(
  body: Record<string, unknown>,
  service: SurveyFatigueWindowService
): Response {
  const delivery = service.recordSurveySent({
    tenantId: readRequiredString(body, "tenantId"),
    respondentId: readRequiredString(body, "respondentId"),
    surveyId: readRequiredString(body, "surveyId"),
    sentAt: readRequiredString(body, "sentAt"),
    completed: readOptionalBoolean(body, "completed"),
    respondedAt: readOptionalString(body, "respondedAt"),
    localHour: readOptionalNumber(body, "localHour"),
  });
  return jsonResponse({ ok: true, delivery }, 201);
}

function handleSetOptOut(body: Record<string, unknown>, service: SurveyFatigueWindowService): Response {
  const optedOut = body.optedOut;
  if (typeof optedOut !== "boolean") {
    throw new Error("optedOut must be a boolean");
  }
  const profile = service.setOptOut({
    tenantId: readRequiredString(body, "tenantId"),
    respondentId: readRequiredString(body, "respondentId"),
    optedOut,
    updatedAt: readOptionalString(body, "updatedAt"),
    reason: readOptionalString(body, "reason"),
  });
  return jsonResponse({ ok: true, profile }, 200);
}

function handleEvaluateSendWindow(
  body: Record<string, unknown>,
  service: SurveyFatigueWindowService
): Response {
  const evaluation = service.evaluateSendWindow({
    tenantId: readRequiredString(body, "tenantId"),
    respondentId: readRequiredString(body, "respondentId"),
    now: readOptionalString(body, "now"),
    timezoneOffsetMinutes: readOptionalNumber(body, "timezoneOffsetMinutes"),
    preferredHours: readOptionalHours(body),
    cooldownDays: readOptionalNumber(body, "cooldownDays"),
    maxFatigueScore: readOptionalNumber(body, "maxFatigueScore"),
  });
  return jsonResponse({ ok: true, evaluation }, 200);
}

export async function handleGet(
  request: Request,
  service: SurveyFatigueWindowService = defaultService
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId") ?? "";
    const respondentId = url.searchParams.get("respondentId") ?? "";
    const now = url.searchParams.get("now") ?? undefined;
    const profile = service.getFatigueProfile(tenantId, respondentId, now);
    return jsonResponse({ ok: true, profile }, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request";
    return jsonResponse({ ok: false, error: message }, 400);
  }
}

export async function handlePost(
  request: Request,
  service: SurveyFatigueWindowService = defaultService
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
  }

  if (!isRecord(rawBody)) {
    return jsonResponse({ ok: false, error: "Request body must be a JSON object" }, 400);
  }

  try {
    const action = readRequiredString(rawBody, "action");
    if (action === "record_activity") {
      return handleRecordActivity(rawBody, service);
    }
    if (action === "record_survey_sent") {
      return handleRecordSurveySent(rawBody, service);
    }
    if (action === "set_opt_out") {
      return handleSetOptOut(rawBody, service);
    }
    if (action === "evaluate_send_window") {
      return handleEvaluateSendWindow(rawBody, service);
    }
    return jsonResponse({ ok: false, error: `Unsupported action: ${action}` }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request";
    return jsonResponse({ ok: false, error: message }, 400);
  }
}
