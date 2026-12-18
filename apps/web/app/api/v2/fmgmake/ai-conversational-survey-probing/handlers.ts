import { ZodError } from "zod";
import {
  ProbingPostActionSchema,
  ProbingServiceError,
  R22_F03_CONTRACT_TIER,
  R22_F03_FEATURE_ID,
  defaultProbingService,
} from "../../../../../../../core/ai";
import type {
  ActorContext,
  ConversationalSurveyProbingService,
  ProbingPostAction,
} from "../../../../../../../core/ai";

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
      "x-feature-id": R22_F03_FEATURE_ID,
      "x-contract-tier": R22_F03_CONTRACT_TIER,
    },
  });
}

function extractActorContext(request: Request): ActorContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (actorId.length === 0 || tenantId.length === 0 || rawRoles.length === 0) {
    return null;
  }

  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  if (roles.length === 0) {
    return null;
  }

  return { actorId, tenantId, roles };
}

function unauthorizedResponse(): Response {
  return jsonResponse(
    {
      error: {
        code: "UNAUTHORIZED",
        message: "Missing required ReBAC headers: x-actor-id, x-tenant-id, x-actor-roles",
      },
    },
    401
  );
}

function handleError(error: unknown): Response {
  if (error instanceof ProbingServiceError) {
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

  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request payload failed schema validation",
          issues: error.issues,
        },
      },
      400
    );
  }

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing conversational survey probing request",
      },
    },
    500
  );
}

async function parseRequestJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ProbingServiceError("VALIDATION_ERROR", 400, "Request body must be valid JSON");
  }
}

function executePostAction(
  service: ConversationalSurveyProbingService,
  actor: ActorContext,
  action: ProbingPostAction,
  idempotencyKey?: string
): Response {
  if (action.action === "start_session") {
    const result = service.startSession(actor, action, idempotencyKey);
    const status = result.idempotentReplay ? 200 : 201;
    return jsonResponse(
      {
        session: result.data,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
        latencyMs: result.latencyMs,
      },
      status
    );
  }

  if (action.action === "submit_turn") {
    const result = service.submitTurn(actor, action, idempotencyKey);
    return jsonResponse(
      {
        session: result.data,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
        latencyMs: result.latencyMs,
      },
      200
    );
  }

  const result = service.setDegradedMode(actor, action, idempotencyKey);
  return jsonResponse(
    {
      degradedMode: result.data,
      idempotentReplay: result.idempotentReplay,
      event: result.event,
      latencyMs: result.latencyMs,
    },
    200
  );
}

export async function handleGet(
  request: Request,
  service: ConversationalSurveyProbingService = defaultProbingService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  try {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";

    if (sessionId.length > 0) {
      const session = service.getSession(actor, sessionId);
      return jsonResponse(
        {
          session,
          telemetry: service.getSlaTelemetry(),
        },
        200
      );
    }

    const listed = service.listSessions(actor);
    return jsonResponse(listed, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: ConversationalSurveyProbingService = defaultProbingService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  try {
    const body = await parseRequestJson(request);
    const parsedAction = ProbingPostActionSchema.parse(body);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || undefined;
    return executePostAction(service, actor, parsedAction, idempotencyKey);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  service: ConversationalSurveyProbingService = defaultProbingService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  try {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    if (sessionId.length === 0) {
      throw new ProbingServiceError("VALIDATION_ERROR", 400, "Query parameter sessionId is required");
    }

    const result = service.closeSession(actor, sessionId);
    return jsonResponse(
      {
        session: result.data,
        event: result.event,
        latencyMs: result.latencyMs,
      },
      200
    );
  } catch (error) {
    return handleError(error);
  }
}
