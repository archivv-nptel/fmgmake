import {
  PmfError,
  type PmfTrackerStore,
  PmfUnauthorizedError,
  PmfValidationError,
  defaultPmfTrackerStore,
  isPmfDisappointmentChoice,
} from "../../../../../../../core/pmf-tracker";

const JSON_HEADERS = {
  "content-type": "application/json",
} as const;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_HEADERS,
  });
}

export function extractTenantId(request: Request): string {
  const header = request.headers.get("x-tenant-id");
  const trimmed = header?.trim() ?? "";
  if (!trimmed) {
    throw new PmfUnauthorizedError("x-tenant-id header is required");
  }
  return trimmed;
}

function handleError(error: unknown): Response {
  if (error instanceof PmfError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    },
    500
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new PmfValidationError(`${key} must be a string`);
  }
  return value;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new PmfValidationError(`${key} must be a non-empty string`);
  }
  return value;
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new PmfValidationError(`${key} must be a valid number`);
  }
  return value;
}

function parseOptionalQueryNumber(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null || !raw.trim()) {
    return undefined;
  }
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) {
    throw new PmfValidationError(`${key} query parameter must be a number`);
  }
  return parsed;
}

export async function handleGet(
  request: Request,
  store: PmfTrackerStore = defaultPmfTrackerStore
): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    const url = new URL(request.url);
    const campaignId = url.searchParams.get("campaignId")?.trim();
    const action = url.searchParams.get("action")?.trim();

    if (!campaignId) {
      const campaigns = store.listCampaigns(tenantId);
      return jsonResponse({ campaigns }, 200);
    }

    if (action === "sample") {
      const userId = url.searchParams.get("userId")?.trim() ?? "";
      const decision = store.evaluateSamplingEligibility({
        tenantId,
        campaignId,
        userId,
        accountAgeDays: parseOptionalQueryNumber(url.searchParams, "accountAgeDays"),
        sessionCount: parseOptionalQueryNumber(url.searchParams, "sessionCount"),
        lastSurveyedAt: url.searchParams.get("lastSurveyedAt")?.trim() || undefined,
        nowIso: url.searchParams.get("nowIso")?.trim() || undefined,
      });
      return jsonResponse({ sampling: decision }, 200);
    }

    const report = store.getCohortReport({
      tenantId,
      campaignId,
      cohort: url.searchParams.get("cohort")?.trim() || undefined,
      period: url.searchParams.get("period")?.trim() || undefined,
      segment: url.searchParams.get("segment")?.trim() || undefined,
    });
    return jsonResponse({ report }, 200);
  } catch (error: unknown) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  store: PmfTrackerStore = defaultPmfTrackerStore
): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      throw new PmfValidationError("Request body must be valid JSON");
    }

    if (!isRecord(payload)) {
      throw new PmfValidationError("Request body must be a JSON object");
    }

    const action = requiredString(payload, "action");

    switch (action) {
      case "create_campaign": {
        const campaign = store.createCampaign({
          tenantId,
          name: requiredString(payload, "name"),
          question: optionalString(payload, "question"),
          samplingRate: optionalNumber(payload, "samplingRate"),
          minAccountAgeDays: optionalNumber(payload, "minAccountAgeDays"),
          minSessions: optionalNumber(payload, "minSessions"),
          cooldownDays: optionalNumber(payload, "cooldownDays"),
          nowIso: optionalString(payload, "nowIso"),
        });
        return jsonResponse({ campaign }, 201);
      }
      case "record_response": {
        const choice = payload["choice"];
        if (!isPmfDisappointmentChoice(choice)) {
          throw new PmfValidationError("Invalid Sean Ellis PMF choice");
        }
        const response = store.recordResponse({
          tenantId,
          campaignId: requiredString(payload, "campaignId"),
          userId: requiredString(payload, "userId"),
          choice,
          cohort: optionalString(payload, "cohort"),
          period: optionalString(payload, "period"),
          segment: optionalString(payload, "segment"),
          primaryBenefit: optionalString(payload, "primaryBenefit"),
          idealUserDescription: optionalString(payload, "idealUserDescription"),
          improvementSuggestion: optionalString(payload, "improvementSuggestion"),
          submittedAt: optionalString(payload, "submittedAt"),
        });
        return jsonResponse({ response }, 201);
      }
      case "evaluate_sampling": {
        const decision = store.evaluateSamplingEligibility({
          tenantId,
          campaignId: requiredString(payload, "campaignId"),
          userId: requiredString(payload, "userId"),
          accountAgeDays: optionalNumber(payload, "accountAgeDays"),
          sessionCount: optionalNumber(payload, "sessionCount"),
          lastSurveyedAt: optionalString(payload, "lastSurveyedAt"),
          nowIso: optionalString(payload, "nowIso"),
        });
        return jsonResponse({ sampling: decision }, 200);
      }
      default:
        throw new PmfValidationError(`Unsupported action "${action}"`);
    }
  } catch (error: unknown) {
    return handleError(error);
  }
}
