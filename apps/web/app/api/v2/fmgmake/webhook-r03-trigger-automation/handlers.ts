import { z } from "zod";
import { defaultWebhookService } from "../../../../../../../core/webhook/index";
import type { ActorContext, WebhookR03AutomationService } from "../../../../../../../core/webhook/index";

const jsonPrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const registerWebhookBodySchema = z.object({
  action: z.literal("register_webhook"),
  targetUrl: z.string().min(1),
  eventTypes: z.array(z.string().min(1)).min(1),
  signingSecret: z.string().min(8),
  maxRetries: z.number().int().min(1).max(10).optional(),
});

const dispatchTriggerBodySchema = z.object({
  action: z.literal("dispatch_trigger"),
  webhookId: z.string().min(1),
  idempotencyKey: z.string().min(1).optional(),
  payload: z.record(z.string(), jsonPrimitiveSchema),
  simulateFailure: z.boolean().optional(),
  coldStartMs: z.number().min(0).max(5000).optional(),
});

const setDegradedModeBodySchema = z.object({
  action: z.literal("set_degraded_mode"),
  enabled: z.boolean(),
});

const postRequestBodySchema = z.discriminatedUnion("action", [
  registerWebhookBodySchema,
  dispatchTriggerBodySchema,
  setDegradedModeBodySchema,
]);

type RegisterWebhookBody = z.infer<typeof registerWebhookBodySchema>;
type DispatchTriggerBody = z.infer<typeof dispatchTriggerBodySchema>;
type SetDegradedModeBody = z.infer<typeof setDegradedModeBodySchema>;

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function extractActorContext(request: Request): ActorContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (actorId === "" || tenantId === "") {
    return null;
  }
  const rawRoles = request.headers.get("x-actor-roles") ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role !== "");
  return { actorId, tenantId, roles };
}

function unauthorizedResponse(): Response {
  return jsonResponse(
    {
      code: "UNAUTHORIZED",
      message: "Missing required x-actor-id or x-tenant-id headers",
    },
    401
  );
}

function executeRegisterWebhook(
  actor: ActorContext,
  body: RegisterWebhookBody,
  service: WebhookR03AutomationService
): Response {
  const result = service.registerWebhook(actor, {
    targetUrl: body.targetUrl,
    eventTypes: body.eventTypes,
    signingSecret: body.signingSecret,
    maxRetries: body.maxRetries,
  });
  if (!result.ok) {
    return jsonResponse({ code: result.code, message: result.message }, result.status);
  }
  return jsonResponse({ subscription: result.data }, result.status);
}

function executeDispatchTrigger(
  request: Request,
  actor: ActorContext,
  body: DispatchTriggerBody,
  service: WebhookR03AutomationService
): Response {
  const headerKey = request.headers.get("idempotency-key")?.trim() ?? "";
  const idempotencyKey = headerKey !== "" ? headerKey : (body.idempotencyKey ?? "");
  if (idempotencyKey === "") {
    return jsonResponse(
      {
        code: "MISSING_IDEMPOTENCY_KEY",
        message: "Idempotency-Key header or idempotencyKey field is required",
      },
      400
    );
  }

  const result = service.dispatchTrigger(actor, {
    webhookId: body.webhookId,
    idempotencyKey,
    payload: body.payload,
    simulateFailure: body.simulateFailure,
    coldStartMs: body.coldStartMs,
  });
  if (!result.ok) {
    return jsonResponse({ code: result.code, message: result.message }, result.status);
  }
  return jsonResponse(result.data, result.status);
}

function executeSetDegradedMode(body: SetDegradedModeBody, service: WebhookR03AutomationService): Response {
  const updated = service.setDegradedMode(body.enabled);
  return jsonResponse(updated, 200);
}

export async function handleGet(
  request: Request,
  service: WebhookR03AutomationService = defaultWebhookService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }
  const snapshot = service.getSnapshot(actor);
  return jsonResponse(snapshot, 200);
}

export async function handlePost(
  request: Request,
  service: WebhookR03AutomationService = defaultWebhookService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ code: "INVALID_JSON", message: "Request body must be valid JSON" }, 400);
  }

  const parsed = postRequestBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        code: "VALIDATION_ERROR",
        message: "Request payload failed schema validation",
        issues: parsed.error.issues,
      },
      400
    );
  }

  if (parsed.data.action === "register_webhook") {
    return executeRegisterWebhook(actor, parsed.data, service);
  }
  if (parsed.data.action === "dispatch_trigger") {
    return executeDispatchTrigger(request, actor, parsed.data, service);
  }
  return executeSetDegradedMode(parsed.data, service);
}

export async function handleDelete(
  request: Request,
  service: WebhookR03AutomationService = defaultWebhookService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  const url = new URL(request.url);
  const webhookId = url.searchParams.get("webhookId")?.trim() ?? "";
  if (webhookId === "") {
    return jsonResponse(
      {
        code: "MISSING_WEBHOOK_ID",
        message: "Query parameter webhookId is required",
      },
      400
    );
  }

  const result = service.deleteWebhook(actor, webhookId);
  if (!result.ok) {
    return jsonResponse({ code: result.code, message: result.message }, result.status);
  }
  return jsonResponse(result.data, result.status);
}
