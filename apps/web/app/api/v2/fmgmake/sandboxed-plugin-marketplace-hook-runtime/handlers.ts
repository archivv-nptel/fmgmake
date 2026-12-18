import { z } from "zod";
import {
  ActorRoleSchema,
  HookExecutionInputSchema,
  PluginInstallInputSchema,
  RuntimeServiceError,
  SetDegradedModeInputSchema,
  defaultPluginRuntimeService,
} from "../../../../../../../plugins/runtime/index";
import type {
  ActorContext,
  ActorRole,
  SandboxedPluginRuntimeService,
} from "../../../../../../../plugins/runtime/index";

const InstallActionSchema = PluginInstallInputSchema.extend({
  action: z.literal("install"),
  tenantId: z.string().trim().min(1).optional(),
});

const ExecuteHookActionSchema = HookExecutionInputSchema.extend({
  action: z.literal("execute_hook"),
  tenantId: z.string().trim().min(1).optional(),
});

const SetDegradedModeActionSchema = SetDegradedModeInputSchema.extend({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().trim().min(1).optional(),
});

const PostBodySchema = z.discriminatedUnion("action", [
  InstallActionSchema,
  ExecuteHookActionSchema,
  SetDegradedModeActionSchema,
]);

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function errorResponse(status: number, code: string, message: string, details?: unknown): Response {
  return jsonResponse(
    {
      error: code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
    status
  );
}

function extractActorContext(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (actorId.length === 0 || tenantId.length === 0 || rawRoles.length === 0) {
    throw new RuntimeServiceError(
      401,
      "UNAUTHORIZED",
      "Missing required authentication headers: x-actor-id, x-tenant-id, x-actor-roles."
    );
  }

  const parsedRoles: ActorRole[] = [];
  for (const part of rawRoles.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const roleCheck = ActorRoleSchema.safeParse(trimmed);
    if (!roleCheck.success) {
      throw new RuntimeServiceError(401, "INVALID_ACTOR_ROLE", `Unsupported actor role "${trimmed}".`);
    }
    parsedRoles.push(roleCheck.data);
  }

  if (parsedRoles.length === 0) {
    throw new RuntimeServiceError(
      401,
      "UNAUTHORIZED",
      "At least one valid role in x-actor-roles is required."
    );
  }

  return {
    actorId,
    tenantId,
    roles: parsedRoles,
  };
}

function assertTenantMatch(actor: ActorContext, requestedTenantId: string | null | undefined): void {
  if (
    requestedTenantId !== null &&
    requestedTenantId !== undefined &&
    requestedTenantId.trim().length > 0 &&
    requestedTenantId.trim() !== actor.tenantId
  ) {
    throw new RuntimeServiceError(
      403,
      "CROSS_TENANT_FORBIDDEN",
      "Requested tenant does not match authenticated actor tenant."
    );
  }
}

function handleRuntimeError(err: unknown): Response {
  if (err instanceof RuntimeServiceError) {
    return errorResponse(err.statusCode, err.code, err.message);
  }
  return errorResponse(500, "INTERNAL_ERROR", "Unexpected error in sandboxed plugin runtime.");
}

export function handleGet(
  request: Request,
  service: SandboxedPluginRuntimeService = defaultPluginRuntimeService
): Response {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    assertTenantMatch(actor, url.searchParams.get("tenantId"));

    const overview = service.getOverview(actor);
    return jsonResponse(overview, 200);
  } catch (err) {
    return handleRuntimeError(err);
  }
}

export async function handlePost(
  request: Request,
  service: SandboxedPluginRuntimeService = defaultPluginRuntimeService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);

    let rawJson: unknown;
    try {
      rawJson = await request.json();
    } catch {
      return errorResponse(400, "INVALID_JSON", "Request body must be valid JSON.");
    }

    const parsed = PostBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return errorResponse(400, "VALIDATION_ERROR", "Invalid request payload.", parsed.error.issues);
    }

    const payload = parsed.data;
    assertTenantMatch(actor, payload.tenantId);

    switch (payload.action) {
      case "install": {
        const result = service.installPlugin(actor, payload);
        return jsonResponse(result, 201);
      }
      case "execute_hook": {
        const result = service.executeHook(actor, payload);
        return jsonResponse(result, 200);
      }
      case "set_degraded_mode": {
        const result = service.setDegradedMode(actor, payload);
        return jsonResponse(result, 200);
      }
      default: {
        return errorResponse(400, "UNSUPPORTED_ACTION", "Unsupported action.");
      }
    }
  } catch (err) {
    return handleRuntimeError(err);
  }
}

export function handleDelete(
  request: Request,
  service: SandboxedPluginRuntimeService = defaultPluginRuntimeService
): Response {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    assertTenantMatch(actor, url.searchParams.get("tenantId"));

    const pluginId = url.searchParams.get("pluginId")?.trim() ?? "";
    if (pluginId.length === 0) {
      return errorResponse(400, "MISSING_PLUGIN_ID", 'Query parameter "pluginId" is required.');
    }

    const result = service.revokePlugin(actor, pluginId);
    return jsonResponse(result, 200);
  } catch (err) {
    return handleRuntimeError(err);
  }
}
