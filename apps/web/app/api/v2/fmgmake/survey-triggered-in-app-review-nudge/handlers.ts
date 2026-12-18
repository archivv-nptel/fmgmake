import type {
  NpsSegment,
  PlatformTarget,
  ReviewNudgeService,
  ReviewPlatform,
} from "../../../../../../../core/review-nudge";
import {
  ReviewNudgeError,
  defaultReviewNudgeService,
  lintReviewNudgeCopy,
} from "../../../../../../../core/review-nudge";

const VALID_PLATFORMS: readonly ReviewPlatform[] = ["g2", "trustpilot", "app_store", "play_store"];

const VALID_SEGMENTS: readonly NpsSegment[] = ["promoter", "passive", "detractor"];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = readOptionalString(record, key);
  if (!value || value.trim().length === 0) {
    throw new ReviewNudgeError(`Field "${key}" must be a non-empty string`, 400, "VALIDATION_ERROR");
  }
  return value;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function isReviewPlatform(value: unknown): value is ReviewPlatform {
  return typeof value === "string" && VALID_PLATFORMS.some((platform) => platform === value);
}

function isNpsSegment(value: unknown): value is NpsSegment {
  return typeof value === "string" && VALID_SEGMENTS.some((segment) => segment === value);
}

function parsePlatformTargets(value: unknown): PlatformTarget[] {
  if (!Array.isArray(value)) {
    throw new ReviewNudgeError('Field "platforms" must be an array', 400, "VALIDATION_ERROR");
  }

  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new ReviewNudgeError(
        `Platform target at index ${String(index)} must be an object`,
        400,
        "VALIDATION_ERROR"
      );
    }
    const platform = item.platform;
    if (!isReviewPlatform(platform)) {
      throw new ReviewNudgeError(`Invalid platform at index ${String(index)}`, 400, "VALIDATION_ERROR");
    }
    const destinationId = readRequiredString(item, "destinationId");
    const priority = readOptionalNumber(item, "priority") ?? index + 1;
    const enabled = readOptionalBoolean(item, "enabled") ?? true;
    return { platform, destinationId, priority, enabled };
  });
}

function requireTenantId(request: Request): string {
  const headerValue = request.headers.get("x-tenant-id");
  if (!headerValue || headerValue.trim().length === 0) {
    throw new ReviewNudgeError("Missing x-tenant-id header", 401, "UNAUTHORIZED");
  }
  return headerValue.trim();
}

function assertTenantMatch(headerTenantId: string, candidateTenantId: string | null | undefined): void {
  if (candidateTenantId && candidateTenantId.trim() !== headerTenantId) {
    throw new ReviewNudgeError("Cross-tenant access denied", 403, "FORBIDDEN");
  }
}

function handleError(error: unknown): Response {
  if (error instanceof ReviewNudgeError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        violations: error.violations,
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

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ReviewNudgeError("Request body must be valid JSON", 400, "VALIDATION_ERROR");
  }
  if (!isRecord(parsed)) {
    throw new ReviewNudgeError("Request body must be a JSON object", 400, "VALIDATION_ERROR");
  }
  return parsed;
}

function handleCreateConfigAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: ReviewNudgeService
): Response {
  const config = service.createConfig({
    tenantId,
    surveyId: readRequiredString(body, "surveyId"),
    name: readRequiredString(body, "name"),
    enabled: readOptionalBoolean(body, "enabled"),
    promptCopy: readRequiredString(body, "promptCopy"),
    neutralFallbackCopy: readOptionalString(body, "neutralFallbackCopy"),
    platforms: parsePlatformTargets(body.platforms),
    cooldownDays: readOptionalNumber(body, "cooldownDays"),
    incentiveOffered: readOptionalBoolean(body, "incentiveOffered"),
    incentiveConditionedOnPositiveRating: readOptionalBoolean(body, "incentiveConditionedOnPositiveRating"),
    blockNonPromoters: readOptionalBoolean(body, "blockNonPromoters"),
  });
  return jsonResponse({ config }, 201);
}

function handleLintCopyAction(body: Record<string, unknown>): Response {
  const copy = readRequiredString(body, "copy");
  const result = lintReviewNudgeCopy(copy);
  return jsonResponse({ lint: result }, 200);
}

function handleEvaluateSurveyAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: ReviewNudgeService
): Response {
  const npsScore = readOptionalNumber(body, "npsScore");
  if (npsScore === undefined) {
    throw new ReviewNudgeError('Field "npsScore" must be a number', 400, "VALIDATION_ERROR");
  }

  const rawPlatform = body.preferredPlatform;
  if (rawPlatform !== undefined && !isReviewPlatform(rawPlatform)) {
    throw new ReviewNudgeError(
      'Field "preferredPlatform" must be a supported review platform',
      400,
      "VALIDATION_ERROR"
    );
  }

  const evaluation = service.evaluateSurveyResponse({
    tenantId,
    configId: readRequiredString(body, "configId"),
    respondentId: readRequiredString(body, "respondentId"),
    npsScore,
    preferredPlatform: rawPlatform,
    evaluatedAt: readOptionalString(body, "evaluatedAt"),
  });
  return jsonResponse({ evaluation }, 200);
}

function handleRecordConversionAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: ReviewNudgeService
): Response {
  const platform = body.platform;
  if (!isReviewPlatform(platform)) {
    throw new ReviewNudgeError(
      'Field "platform" must be a supported review platform',
      400,
      "VALIDATION_ERROR"
    );
  }

  const segment = body.segment;
  if (!isNpsSegment(segment)) {
    throw new ReviewNudgeError(
      'Field "segment" must be promoter, passive, or detractor',
      400,
      "VALIDATION_ERROR"
    );
  }

  const stage = body.stage;
  if (stage !== "deep_link_clicked" && stage !== "review_submitted") {
    throw new ReviewNudgeError(
      'Field "stage" must be deep_link_clicked or review_submitted',
      400,
      "VALIDATION_ERROR"
    );
  }

  const conversion = service.recordConversionEvent({
    tenantId,
    configId: readRequiredString(body, "configId"),
    respondentId: readRequiredString(body, "respondentId"),
    platform,
    segment,
    stage,
    recordedAt: readOptionalString(body, "recordedAt"),
  });
  return jsonResponse({ conversion }, 200);
}

export async function handleGetReviewNudge(
  request: Request,
  service: ReviewNudgeService = defaultReviewNudgeService
): Promise<Response> {
  try {
    const tenantId = requireTenantId(request);
    const url = new URL(request.url);
    assertTenantMatch(tenantId, url.searchParams.get("tenantId"));

    const view = url.searchParams.get("view") ?? "summary";
    const configId = url.searchParams.get("configId") ?? undefined;
    const rawWindowDays = url.searchParams.get("windowDays");
    const parsedWindowDays = rawWindowDays ? Number(rawWindowDays) : 30;
    const windowDays = Number.isFinite(parsedWindowDays) ? parsedWindowDays : 30;

    switch (view) {
      case "metrics":
        return jsonResponse({
          metrics: service.getTrackingMetrics(tenantId, configId, windowDays),
        });
      case "events":
        return jsonResponse({
          events: service.listWebhookEvents(tenantId, configId),
        });
      case "summary":
        return jsonResponse({
          configs: service.listConfigs(tenantId),
          metrics: service.getTrackingMetrics(tenantId, configId, windowDays),
          events: service.listWebhookEvents(tenantId, configId),
        });
      default:
        throw new ReviewNudgeError(`Unsupported view parameter: ${view}`, 400, "VALIDATION_ERROR");
    }
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostReviewNudge(
  request: Request,
  service: ReviewNudgeService = defaultReviewNudgeService
): Promise<Response> {
  try {
    const tenantId = requireTenantId(request);
    const body = await parseJsonBody(request);
    assertTenantMatch(tenantId, readOptionalString(body, "tenantId"));

    const action = readRequiredString(body, "action");
    switch (action) {
      case "create_config":
        return handleCreateConfigAction(tenantId, body, service);
      case "lint_copy":
        return handleLintCopyAction(body);
      case "evaluate_survey":
        return handleEvaluateSurveyAction(tenantId, body, service);
      case "record_conversion":
        return handleRecordConversionAction(tenantId, body, service);
      default:
        throw new ReviewNudgeError(`Unsupported action: ${action}`, 400, "VALIDATION_ERROR");
    }
  } catch (error) {
    return handleError(error);
  }
}
