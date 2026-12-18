import { z } from "zod";
import {
  BridgeAccessError,
  type R07EventTriggerBridgeService,
  type RebacActorContext,
  createR07EventBridgeService,
} from "../../../../../../../core/r07-event-bridge";

const roleSchema = z.enum(["owner", "admin", "editor", "viewer"]);

const actorHeadersSchema = z.object({
  tenantId: z.string().trim().min(1),
  actorId: z.string().trim().min(1),
  roles: z.array(roleSchema).min(1),
});

const attributeValueSchema = z.union([z.string(), z.number().finite(), z.boolean()]);

const predicateSchema = z.object({
  key: z.string().trim().min(1),
  operator: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains"]),
  value: attributeValueSchema,
});

const registerSubscriptionBodySchema = z.object({
  action: z.literal("register_subscription"),
  eventName: z.string().trim().min(1),
  surveyId: z.string().trim().min(1),
  attributePredicates: z.array(predicateSchema).optional(),
  cooldownMs: z.number().finite().min(0),
  maxPromptsPerWindow: z.number().int().min(1),
  windowMs: z.number().finite().positive().optional(),
  enabled: z.boolean().optional(),
});

const behavioralEventSchema = z.object({
  eventId: z.string().trim().min(1).optional(),
  eventName: z.string().trim().min(1),
  clientSessionId: z.string().trim().min(1),
  occurredAtMs: z.number().finite().optional(),
  attributes: z.record(z.string(), attributeValueSchema).default({}),
});

const evaluateBatchBodySchema = z.object({
  action: z.literal("evaluate_batch"),
  events: z.array(behavioralEventSchema),
  receivedAtMs: z.number().finite().optional(),
});

const postBodySchema = z.discriminatedUnion("action", [
  registerSubscriptionBodySchema,
  evaluateBatchBodySchema,
]);

const deleteQuerySchema = z.object({
  subscriptionId: z.string().trim().min(1),
});

function parseActorFromRequest(request: Request): RebacActorContext {
  const tenantId = request.headers.get("x-tenant-id") ?? "";
  const actorId = request.headers.get("x-actor-id") ?? "";
  const rawRoles = request.headers.get("x-actor-roles") ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  const parsed = actorHeadersSchema.safeParse({ tenantId, actorId, roles });
  if (!parsed.success) {
    throw new BridgeAccessError("INVALID_ACTOR", "Missing or invalid ReBAC actor headers.");
  }
  return parsed.data;
}

function mapErrorStatus(error: BridgeAccessError): number {
  if (error.code === "INVALID_ACTOR") {
    return 401;
  }
  if (error.code === "FORBIDDEN") {
    return 403;
  }
  if (error.code === "NOT_FOUND") {
    return 404;
  }
  return 400;
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof BridgeAccessError) {
    return Response.json(
      { error: error.message, code: error.code, cookieFree: true },
      { status: mapErrorStatus(error) }
    );
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      { error: "Invalid request payload.", issues: error.issues, cookieFree: true },
      { status: 400 }
    );
  }
  return Response.json(
    { error: "Unexpected error processing R07 bridge request.", cookieFree: true },
    { status: 500 }
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new BridgeAccessError("VALIDATION_ERROR", "Request body must be valid JSON.");
  }
}

export interface BridgeRouteHandlers {
  readonly GET: (request: Request) => Promise<Response>;
  readonly POST: (request: Request) => Promise<Response>;
  readonly DELETE: (request: Request) => Promise<Response>;
}

export function createBridgeHandlers(service: R07EventTriggerBridgeService): BridgeRouteHandlers {
  return {
    async GET(request: Request): Promise<Response> {
      try {
        const actor = parseActorFromRequest(request);
        const subscriptions = service.listSubscriptions(actor);
        const metrics = service.getMetrics(actor);
        return Response.json({ cookieFree: true, subscriptions, metrics }, { status: 200 });
      } catch (error: unknown) {
        return toErrorResponse(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const actor = parseActorFromRequest(request);
        const rawBody = await parseJsonBody(request);
        const parsed = postBodySchema.parse(rawBody);

        if (parsed.action === "register_subscription") {
          const subscription = service.registerSubscription(actor, {
            eventName: parsed.eventName,
            surveyId: parsed.surveyId,
            attributePredicates: parsed.attributePredicates,
            cooldownMs: parsed.cooldownMs,
            maxPromptsPerWindow: parsed.maxPromptsPerWindow,
            windowMs: parsed.windowMs,
            enabled: parsed.enabled,
          });
          return Response.json({ cookieFree: true, subscription }, { status: 201 });
        }

        const evaluation = service.evaluateBatch(actor, {
          events: parsed.events,
          receivedAtMs: parsed.receivedAtMs,
        });
        return Response.json({ cookieFree: true, evaluation }, { status: 200 });
      } catch (error: unknown) {
        return toErrorResponse(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const actor = parseActorFromRequest(request);
        const url = new URL(request.url);
        const parsedQuery = deleteQuerySchema.parse({
          subscriptionId: url.searchParams.get("subscriptionId") ?? "",
        });
        service.deleteSubscription(actor, parsedQuery.subscriptionId);
        return Response.json(
          { cookieFree: true, deleted: true, subscriptionId: parsedQuery.subscriptionId },
          { status: 200 }
        );
      } catch (error: unknown) {
        return toErrorResponse(error);
      }
    },
  };
}

const defaultService = createR07EventBridgeService();
const defaultHandlers = createBridgeHandlers(defaultService);

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const DELETE = defaultHandlers.DELETE;
