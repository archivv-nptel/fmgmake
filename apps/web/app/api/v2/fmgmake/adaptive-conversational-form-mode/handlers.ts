import { z } from "zod";
import {
  AdaptiveConversationalFormService,
  ConversationalFormError,
} from "../../../../../../../core/conversational-form";
import type { ActorRole, RebacActorContext } from "../../../../../../../core/conversational-form";

const slotDefinitionSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  prompt: z.string().min(1),
  type: z.enum(["text", "number", "email", "enum", "boolean"]),
  required: z.boolean(),
  enumOptions: z.array(z.string().min(1)).optional(),
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
});

const postRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_session"),
    formId: z.string().min(1),
    slots: z.array(slotDefinitionSchema).min(1),
  }),
  z.object({
    action: z.literal("submit_turn"),
    sessionId: z.string().min(1),
    userMessage: z.string(),
    slotKey: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal("resolve_fallback"),
    sessionId: z.string().min(1),
    slotKey: z.string().min(1),
    resolution: z.enum(["widget_submit", "skip"]),
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  }),
]);

const defaultService = new AdaptiveConversationalFormService();

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isActorRole(value: string): value is ActorRole {
  return value === "owner" || value === "editor" || value === "viewer" || value === "respondent";
}

function parseActorContext(request: Request): RebacActorContext | null {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }

  const parsedRoles = rolesHeader
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry): entry is ActorRole => isActorRole(entry));

  const roles: readonly ActorRole[] = parsedRoles.length > 0 ? parsedRoles : ["respondent"];

  return { tenantId, actorId, roles };
}

function handleRouteError(error: unknown): Response {
  if (error instanceof ConversationalFormError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "Invalid request payload.",
        code: "VALIDATION_ERROR",
        issues: error.issues,
      },
      400
    );
  }
  return jsonResponse({ error: "Internal server error.", code: "INTERNAL_ERROR" }, 500);
}

export async function handleGet(
  request: Request,
  service: AdaptiveConversationalFormService = defaultService
): Promise<Response> {
  const actor = parseActorContext(request);
  if (!actor) {
    return jsonResponse({ error: "Missing x-tenant-id or x-actor-id header.", code: "UNAUTHORIZED" }, 401);
  }

  try {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId");
    const exportMode = url.searchParams.get("export");

    if (sessionId && exportMode === "json") {
      const exported = service.exportStructuredJson(actor, sessionId);
      return jsonResponse({ data: exported }, 200);
    }

    if (sessionId) {
      const session = service.getSession(actor, sessionId);
      return jsonResponse({ data: session }, 200);
    }

    const sessions = service.listSessions(actor);
    return jsonResponse({ data: sessions }, 200);
  } catch (error: unknown) {
    return handleRouteError(error);
  }
}

export async function handlePost(
  request: Request,
  service: AdaptiveConversationalFormService = defaultService
): Promise<Response> {
  const actor = parseActorContext(request);
  if (!actor) {
    return jsonResponse({ error: "Missing x-tenant-id or x-actor-id header.", code: "UNAUTHORIZED" }, 401);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON.", code: "VALIDATION_ERROR" }, 400);
  }

  try {
    const payload = postRequestSchema.parse(rawBody);
    if (payload.action === "create_session") {
      const session = service.createSession(actor, {
        formId: payload.formId,
        slots: payload.slots,
      });
      return jsonResponse({ data: session }, 201);
    }

    if (payload.action === "submit_turn") {
      const result = service.submitTurn(actor, {
        sessionId: payload.sessionId,
        userMessage: payload.userMessage,
        slotKey: payload.slotKey,
      });
      return jsonResponse({ data: result }, 200);
    }

    const resolved = service.resolveFallback(actor, {
      sessionId: payload.sessionId,
      slotKey: payload.slotKey,
      action: payload.resolution,
      value: payload.value,
    });
    return jsonResponse({ data: resolved }, 200);
  } catch (error: unknown) {
    return handleRouteError(error);
  }
}

export async function handleDelete(
  request: Request,
  service: AdaptiveConversationalFormService = defaultService
): Promise<Response> {
  const actor = parseActorContext(request);
  if (!actor) {
    return jsonResponse({ error: "Missing x-tenant-id or x-actor-id header.", code: "UNAUTHORIZED" }, 401);
  }

  try {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId");
    if (!sessionId) {
      return jsonResponse(
        { error: "Missing required sessionId query parameter.", code: "VALIDATION_ERROR" },
        400
      );
    }
    const result = service.deleteSession(actor, sessionId);
    return jsonResponse({ data: result }, 200);
  } catch (error: unknown) {
    return handleRouteError(error);
  }
}
