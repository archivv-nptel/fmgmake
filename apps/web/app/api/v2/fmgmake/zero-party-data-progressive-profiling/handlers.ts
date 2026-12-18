import {
  ProgressiveProfilingError,
  ProgressiveProfilingStore,
  createProgressiveProfilingStore,
} from "../../../../../../../core/progressive-profiling";
import type { ProfileQuestion, TraitValue } from "../../../../../../../core/progressive-profiling";

let defaultStore: ProgressiveProfilingStore = createProgressiveProfilingStore();

export function resetDefaultProgressiveProfilingStore(): void {
  defaultStore = createProgressiveProfilingStore();
}

export function getDefaultProgressiveProfilingStore(): ProgressiveProfilingStore {
  return defaultStore;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractTenantId(request: Request): string | null {
  const header = request.headers.get("x-tenant-id");
  if (!header) {
    return null;
  }
  const trimmed = header.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new ProgressiveProfilingError("INVALID_INPUT", `${key} must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" ? value : undefined;
}

function readTraitValue(record: Record<string, unknown>, key: string): TraitValue | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value) && value.every((item): item is string => typeof item === "string")) {
    return value;
  }
  throw new ProgressiveProfilingError(
    "INVALID_INPUT",
    `${key} must be a string, number, boolean, or string array`
  );
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof ProgressiveProfilingError) {
    switch (error.code) {
      case "UNAUTHORIZED_TENANT": {
        return jsonResponse({ error: error.code, message: error.message }, 401);
      }
      case "FORBIDDEN_CROSS_TENANT": {
        return jsonResponse({ error: error.code, message: error.message }, 403);
      }
      case "PLAN_NOT_FOUND":
      case "QUESTION_NOT_FOUND": {
        return jsonResponse({ error: error.code, message: error.message }, 404);
      }
      case "DUPLICATE_SUBMISSION": {
        return jsonResponse({ error: error.code, message: error.message }, 409);
      }
      case "INVALID_INPUT": {
        return jsonResponse({ error: error.code, message: error.message }, 400);
      }
      default: {
        return jsonResponse({ error: "INTERNAL_ERROR", message: error.message }, 500);
      }
    }
  }
  return jsonResponse({ error: "INTERNAL_ERROR", message: "Unexpected server error" }, 500);
}

export async function handleGet(
  request: Request,
  store: ProgressiveProfilingStore = defaultStore
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED_TENANT",
        message: "Missing required x-tenant-id header",
      },
      401
    );
  }

  try {
    const url = new URL(request.url);
    const queryTenantId = url.searchParams.get("tenantId")?.trim();
    if (queryTenantId && queryTenantId !== tenantId) {
      return jsonResponse(
        {
          error: "FORBIDDEN_CROSS_TENANT",
          message: "Query tenantId does not match authenticated x-tenant-id",
        },
        403
      );
    }

    const action = url.searchParams.get("action")?.trim() ?? "";
    const planId = url.searchParams.get("planId")?.trim() ?? "";
    const userId = url.searchParams.get("userId")?.trim() ?? "";
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";

    let resolvedAction = action;
    if (!resolvedAction) {
      if (planId && userId && sessionId) {
        resolvedAction = "next_question";
      } else if (planId && userId) {
        resolvedAction = "profile";
      } else {
        resolvedAction = "list_plans";
      }
    }

    switch (resolvedAction) {
      case "list_plans": {
        const plans = store.listPlans(tenantId);
        return jsonResponse({ plans }, 200);
      }
      case "next_question": {
        const result = store.getNextQuestionForSession({
          tenantId,
          planId,
          userId,
          sessionId,
        });
        return jsonResponse({ result }, 200);
      }
      case "profile": {
        const profile = store.getUserProfile({
          tenantId,
          planId,
          userId,
        });
        return jsonResponse({ profile }, 200);
      }
      default: {
        return jsonResponse(
          {
            error: "INVALID_INPUT",
            message: `Unsupported GET action: ${resolvedAction}`,
          },
          400
        );
      }
    }
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handlePost(
  request: Request,
  store: ProgressiveProfilingStore = defaultStore
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED_TENANT",
        message: "Missing required x-tenant-id header",
      },
      401
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse({ error: "INVALID_INPUT", message: "Request body must be valid JSON" }, 400);
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse({ error: "INVALID_INPUT", message: "Request body must be a JSON object" }, 400);
  }

  const bodyTenantId = readOptionalString(parsedBody, "tenantId")?.trim();
  if (bodyTenantId && bodyTenantId !== tenantId) {
    return jsonResponse(
      {
        error: "FORBIDDEN_CROSS_TENANT",
        message: "Body tenantId does not match authenticated x-tenant-id",
      },
      403
    );
  }

  try {
    const action = readRequiredString(parsedBody, "action");

    switch (action) {
      case "configure_plan": {
        const name = readRequiredString(parsedBody, "name");
        const planId = readOptionalString(parsedBody, "planId");
        const maxQuestionsPerSession = readOptionalNumber(parsedBody, "maxQuestionsPerSession");
        const rawQuestions = parsedBody["questions"];
        if (!Array.isArray(rawQuestions)) {
          throw new ProgressiveProfilingError("INVALID_INPUT", "questions must be an array");
        }
        const questions = rawQuestions as readonly ProfileQuestion[];
        const plan = store.configureProfilePlan({
          tenantId,
          planId,
          name,
          maxQuestionsPerSession,
          questions,
          now: readOptionalString(parsedBody, "now"),
        });
        return jsonResponse({ plan }, 201);
      }
      case "next_question": {
        const result = store.getNextQuestionForSession({
          tenantId,
          planId: readRequiredString(parsedBody, "planId"),
          userId: readRequiredString(parsedBody, "userId"),
          sessionId: readRequiredString(parsedBody, "sessionId"),
          now: readOptionalString(parsedBody, "now"),
        });
        return jsonResponse({ result }, 200);
      }
      case "submit_answer": {
        const result = store.submitTraitAnswer({
          tenantId,
          planId: readRequiredString(parsedBody, "planId"),
          userId: readRequiredString(parsedBody, "userId"),
          sessionId: readRequiredString(parsedBody, "sessionId"),
          questionId: readRequiredString(parsedBody, "questionId"),
          value: readTraitValue(parsedBody, "value"),
          consentGranted: readOptionalBoolean(parsedBody, "consentGranted"),
          consentPurpose: readOptionalString(parsedBody, "consentPurpose"),
          skipped: readOptionalBoolean(parsedBody, "skipped"),
          optOut: readOptionalBoolean(parsedBody, "optOut"),
          capturedAt: readOptionalString(parsedBody, "capturedAt"),
        });
        return jsonResponse({ result }, 200);
      }
      default: {
        return jsonResponse(
          {
            error: "INVALID_INPUT",
            message: `Unsupported POST action: ${action}`,
          },
          400
        );
      }
    }
  } catch (error) {
    return mapErrorToResponse(error);
  }
}
