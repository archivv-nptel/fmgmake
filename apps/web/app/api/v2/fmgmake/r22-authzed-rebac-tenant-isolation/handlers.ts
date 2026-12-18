import { z } from "zod";
import { RebacDomainError, defaultRebacService } from "../../../../../../../auth/rebac/index";
import type { ActorContext, AuthzedRebacService } from "../../../../../../../auth/rebac/index";

const nonEmptyTokenSchema = z.string().trim().min(1).max(128);

const writeTupleActionSchema = z.object({
  action: z.literal("write_tuple"),
  tenantId: nonEmptyTokenSchema.optional(),
  objectType: nonEmptyTokenSchema,
  objectId: nonEmptyTokenSchema,
  relation: nonEmptyTokenSchema,
  subjectType: nonEmptyTokenSchema,
  subjectId: nonEmptyTokenSchema,
});

const checkPermissionActionSchema = z.object({
  action: z.literal("check_permission"),
  tenantId: nonEmptyTokenSchema.optional(),
  objectType: nonEmptyTokenSchema,
  objectId: nonEmptyTokenSchema,
  permission: nonEmptyTokenSchema,
  subjectType: nonEmptyTokenSchema,
  subjectId: nonEmptyTokenSchema,
  consistencyZedToken: nonEmptyTokenSchema.optional(),
});

const setDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  enabled: z.boolean(),
  reason: z.string().trim().min(1).max(256),
});

const postPayloadSchema = z.discriminatedUnion("action", [
  writeTupleActionSchema,
  checkPermissionActionSchema,
  setDegradedModeActionSchema,
]);

const deleteQuerySchema = z.object({
  tupleId: nonEmptyTokenSchema,
});

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractActorContext(request: Request): ActorContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (!actorId || !tenantId || !rawRoles) {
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
      error: "UNAUTHORIZED",
      message: "Missing required SES-1 auth headers: x-actor-id, x-tenant-id, x-actor-roles.",
    },
    401
  );
}

function handleDomainError(error: unknown): Response {
  if (error instanceof RebacDomainError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
        incidentId: error.incidentId,
      },
      error.status
    );
  }

  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "Unexpected ReBAC processing error.",
    },
    500
  );
}

async function parseJsonBody(
  request: Request
): Promise<{ readonly ok: true; readonly data: unknown } | { readonly ok: false }> {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

function executePostAction(
  parsed: z.infer<typeof postPayloadSchema>,
  actor: ActorContext,
  service: AuthzedRebacService
): Response {
  if (parsed.action === "write_tuple") {
    const result = service.writeTuple({
      tenantId: parsed.tenantId ?? actor.tenantId,
      objectType: parsed.objectType,
      objectId: parsed.objectId,
      relation: parsed.relation,
      subjectType: parsed.subjectType,
      subjectId: parsed.subjectId,
      actor,
    });
    return jsonResponse(result, 201);
  }

  if (parsed.action === "check_permission") {
    const decision = service.checkPermission({
      tenantId: parsed.tenantId ?? actor.tenantId,
      objectType: parsed.objectType,
      objectId: parsed.objectId,
      permission: parsed.permission,
      subjectType: parsed.subjectType,
      subjectId: parsed.subjectId,
      consistencyZedToken: parsed.consistencyZedToken,
      actor,
    });
    return jsonResponse(decision, 200);
  }

  const degradedMode = service.setDegradedMode(parsed.enabled, parsed.reason, actor);
  return jsonResponse({ degradedMode }, 200);
}

export async function handleGet(
  request: Request,
  service: AuthzedRebacService = defaultRebacService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId")?.trim() || actor.tenantId;

  try {
    const telemetry = service.getTelemetry(requestedTenantId, actor);
    return jsonResponse(telemetry, 200);
  } catch (error) {
    return handleDomainError(error);
  }
}

export async function handlePost(
  request: Request,
  service: AuthzedRebacService = defaultRebacService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  const body = await parseJsonBody(request);
  if (!body.ok) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Request body must be valid JSON.",
      },
      400
    );
  }

  const parsed = postPayloadSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid ReBAC action payload.",
        issues: parsed.error.issues,
      },
      400
    );
  }

  try {
    return executePostAction(parsed.data, actor, service);
  } catch (error) {
    return handleDomainError(error);
  }
}

export async function handleDelete(
  request: Request,
  service: AuthzedRebacService = defaultRebacService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return unauthorizedResponse();
  }

  const url = new URL(request.url);
  const parsed = deleteQuerySchema.safeParse({
    tupleId: url.searchParams.get("tupleId") ?? "",
  });
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Query parameter 'tupleId' is required.",
        issues: parsed.error.issues,
      },
      400
    );
  }

  try {
    const result = service.deleteTuple(parsed.data.tupleId, actor);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleDomainError(error);
  }
}
