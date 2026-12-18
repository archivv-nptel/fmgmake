import { z } from "zod";
import { MicroSurveyServiceError, createInAppMicroSurveyService } from "../../../../../../../core/in-app";
import type { InAppMicroSurveyService, RebacActorContext } from "../../../../../../../core/in-app";

const behavioralTriggerTypeSchema = z.enum(["page_view", "rage_click", "feature_adoption", "checkout_drop"]);

const behavioralRuleSchema = z.object({
  triggerType: behavioralTriggerTypeSchema,
  routePattern: z.string().min(1).max(200),
  minOccurrences: z.number().int().min(1).max(1000),
  cooldownMs: z.number().int().min(0).max(86_400_000),
  samplingRate: z.number().min(0).max(1),
});

const createSurveyActionSchema = z.object({
  action: z.literal("create_survey"),
  tenantId: z.string().min(1).optional(),
  title: z.string().min(1).max(160),
  prompt: z.string().min(1).max(500),
  rule: behavioralRuleSchema,
});

const behavioralEventSchema = z.object({
  eventId: z.string().min(1).max(120),
  userId: z.string().min(1).max(120),
  triggerType: behavioralTriggerTypeSchema,
  route: z.string().min(1).max(200),
  occurrences: z.number().int().min(1).max(1000),
  timestampMs: z.number().int().nonnegative(),
});

const evaluateTriggerActionSchema = z.object({
  action: z.literal("evaluate_trigger"),
  tenantId: z.string().min(1).optional(),
  events: z.array(behavioralEventSchema).min(1).max(500),
});

const setDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
  reason: z.string().max(240).optional(),
});

const postPayloadSchema = z.discriminatedUnion("action", [
  createSurveyActionSchema,
  evaluateTriggerActionSchema,
  setDegradedModeActionSchema,
]);

type PostPayload = z.infer<typeof postPayloadSchema>;

let defaultService = createInAppMicroSurveyService();

export function getDefaultMicroSurveyService(): InAppMicroSurveyService {
  return defaultService;
}

export function resetDefaultMicroSurveyService(): void {
  defaultService = createInAppMicroSurveyService();
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractActorContext(request: Request): RebacActorContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (!actorId || !tenantId) {
    return null;
  }
  const rawRoles = request.headers.get("x-actor-roles") ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
  return { actorId, tenantId, roles };
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof MicroSurveyServiceError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing micro-survey request.",
      },
    },
    500
  );
}

function handleCreateSurveyAction(
  service: InAppMicroSurveyService,
  actor: RebacActorContext,
  payload: Extract<PostPayload, { action: "create_survey" }>,
  idempotencyKey: string | undefined
): Response {
  const result = service.createSurvey(actor, {
    tenantId: payload.tenantId,
    title: payload.title,
    prompt: payload.prompt,
    rule: payload.rule,
    idempotencyKey,
  });
  return jsonResponse(result, result.idempotentReplay ? 200 : 201);
}

function handleEvaluateTriggerAction(
  service: InAppMicroSurveyService,
  actor: RebacActorContext,
  payload: Extract<PostPayload, { action: "evaluate_trigger" }>,
  idempotencyKey: string | undefined
): Response {
  const result = service.evaluateTriggerBatch(actor, {
    tenantId: payload.tenantId,
    events: payload.events,
    idempotencyKey,
  });
  return jsonResponse(result, 200);
}

function handleSetDegradedModeAction(
  service: InAppMicroSurveyService,
  actor: RebacActorContext,
  payload: Extract<PostPayload, { action: "set_degraded_mode" }>,
  idempotencyKey: string | undefined
): Response {
  const result = service.setDegradedMode(actor, {
    tenantId: payload.tenantId,
    enabled: payload.enabled,
    reason: payload.reason,
    idempotencyKey,
  });
  return jsonResponse(result, 200);
}

function dispatchPostAction(
  service: InAppMicroSurveyService,
  actor: RebacActorContext,
  payload: PostPayload,
  idempotencyKey: string | undefined
): Response {
  switch (payload.action) {
    case "create_survey":
      return handleCreateSurveyAction(service, actor, payload, idempotencyKey);
    case "evaluate_trigger":
      return handleEvaluateTriggerAction(service, actor, payload, idempotencyKey);
    case "set_degraded_mode":
      return handleSetDegradedModeAction(service, actor, payload, idempotencyKey);
  }
}

export function handleGet(request: Request, service: InAppMicroSurveyService = defaultService): Response {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Headers x-actor-id and x-tenant-id are required.",
        },
      },
      401
    );
  }

  try {
    const url = new URL(request.url);
    const requestedTenant = url.searchParams.get("tenantId")?.trim();
    if (requestedTenant && requestedTenant !== actor.tenantId) {
      throw new MicroSurveyServiceError(
        "FORBIDDEN",
        403,
        "Cross-tenant query denied by ReBAC isolation policy."
      );
    }
    const includeArchived = url.searchParams.get("includeArchived") === "true";
    const result = service.listSurveys(actor, includeArchived);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: InAppMicroSurveyService = defaultService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Headers x-actor-id and x-tenant-id are required.",
        },
      },
      401
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request body must be valid JSON.",
        },
      },
      400
    );
  }

  const parsed = postPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() || undefined;

  try {
    return dispatchPostAction(service, actor, parsed.data, idempotencyKey);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export function handleDelete(request: Request, service: InAppMicroSurveyService = defaultService): Response {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Headers x-actor-id and x-tenant-id are required.",
        },
      },
      401
    );
  }

  const url = new URL(request.url);
  const surveyId = url.searchParams.get("surveyId")?.trim() ?? "";
  if (!surveyId) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Query parameter surveyId is required.",
        },
      },
      400
    );
  }

  try {
    const result = service.archiveSurvey(actor, surveyId);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}
