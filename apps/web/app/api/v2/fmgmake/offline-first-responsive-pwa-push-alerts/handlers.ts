import { z } from "zod";
import {
  PwaServiceError,
  R22_F34_CONTRACT_VERSION,
  R22_F34_FEATURE_ID,
  defaultOfflinePwaSyncService,
} from "../../../../../../../mobile/pwa/index";
import type { ActorContext, OfflinePwaSyncService } from "../../../../../../../mobile/pwa/index";

const deltaItemSchema = z.object({
  mutationId: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  operation: z.enum(["upsert", "delete"]),
  clientTimestampMs: z.number().int().nonnegative(),
  payload: z.record(z.string(), z.unknown()),
});

const syncDeltaActionSchema = z.object({
  action: z.literal("sync_delta"),
  tenantId: z.string().min(1).optional(),
  deviceId: z.string().min(1),
  clientCursor: z.number().int().nonnegative(),
  batchId: z.string().min(1).optional(),
  deltas: z.array(deltaItemSchema),
});

const quietHoursSchema = z.object({
  enabled: z.boolean(),
  startHourUtc: z.number().int().min(0).max(23),
  endHourUtc: z.number().int().min(0).max(23),
});

const registerPushActionSchema = z.object({
  action: z.literal("register_push"),
  tenantId: z.string().min(1).optional(),
  deviceId: z.string().min(1),
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(8),
    auth: z.string().min(4),
  }),
  platform: z.enum(["ios_pwa", "android_pwa", "desktop_pwa", "web"]).optional(),
  userAgent: z.string().min(1).optional(),
  quietHours: quietHoursSchema.optional(),
  r08EncryptedEnvelopeEnabled: z.boolean().optional(),
});

const dispatchAlertActionSchema = z.object({
  action: z.literal("dispatch_alert"),
  tenantId: z.string().min(1).optional(),
  alertId: z.string().min(1).optional(),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(2000),
  priority: z.enum(["critical", "high", "normal", "low"]),
  targetDeviceIds: z.array(z.string().min(1)).optional(),
  r08EncryptedEnvelope: z.boolean().optional(),
  r08KeyId: z.string().min(1).optional(),
  evaluatedAtIso: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: "Must be a valid ISO timestamp",
    })
    .optional(),
});

const setDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
  reason: z.string().min(1).max(240).optional(),
});

const postActionSchema = z.discriminatedUnion("action", [
  syncDeltaActionSchema,
  registerPushActionSchema,
  dispatchAlertActionSchema,
  setDegradedModeActionSchema,
]);

function optionalQueryParam(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": R22_F34_FEATURE_ID,
      "x-contract-version": R22_F34_CONTRACT_VERSION,
    },
  });
}

type AuthResult =
  | { readonly ok: true; readonly actor: ActorContext }
  | { readonly ok: false; readonly response: Response };

function authenticateActor(request: Request, requestedTenantId?: string): AuthResult {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  if (actorId.length === 0 || tenantId.length === 0 || roles.length === 0) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "UNAUTHORIZED",
          message: "Missing required authentication headers: x-actor-id, x-tenant-id, x-actor-roles.",
        },
        401
      ),
    };
  }

  if (requestedTenantId !== undefined && requestedTenantId !== tenantId) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "TENANT_ISOLATION_VIOLATION",
          message: `Cross-tenant access denied for tenant '${requestedTenantId}'.`,
        },
        403
      ),
    };
  }

  return {
    ok: true,
    actor: {
      actorId,
      tenantId,
      roles,
    },
  };
}

function handleServiceError(error: unknown): Response {
  if (error instanceof PwaServiceError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_SERVER_ERROR",
      message: "Unexpected error processing offline PWA request.",
    },
    500
  );
}

export function handleGet(
  request: Request,
  service: OfflinePwaSyncService = defaultOfflinePwaSyncService
): Response {
  const url = new URL(request.url);
  const queryTenantId = optionalQueryParam(url, "tenantId");
  const deviceIdFilter = optionalQueryParam(url, "deviceId");

  const auth = authenticateActor(request, queryTenantId);
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const snapshot = service.getSnapshot(auth.actor, deviceIdFilter);
    return jsonResponse(snapshot, 200);
  } catch (error: unknown) {
    return handleServiceError(error);
  }
}

function handleRegisterPushAction(
  service: OfflinePwaSyncService,
  actor: Parameters<OfflinePwaSyncService["registerPushSubscription"]>[0],
  payload: Extract<z.infer<typeof postActionSchema>, { action: "register_push" }>
): Response {
  const result = service.registerPushSubscription(actor, {
    deviceId: payload.deviceId,
    endpoint: payload.endpoint,
    keys: payload.keys,
    ...(payload.platform !== undefined ? { platform: payload.platform } : {}),
    ...(payload.userAgent !== undefined ? { userAgent: payload.userAgent } : {}),
    ...(payload.quietHours !== undefined ? { quietHours: payload.quietHours } : {}),
    ...(payload.r08EncryptedEnvelopeEnabled !== undefined
      ? { r08EncryptedEnvelopeEnabled: payload.r08EncryptedEnvelopeEnabled }
      : {}),
  });
  return jsonResponse(result, 201);
}

function handleDispatchAlertAction(
  service: OfflinePwaSyncService,
  actor: Parameters<OfflinePwaSyncService["dispatchPushAlert"]>[0],
  payload: Extract<z.infer<typeof postActionSchema>, { action: "dispatch_alert" }>
): Response {
  const result = service.dispatchPushAlert(actor, {
    title: payload.title,
    body: payload.body,
    priority: payload.priority,
    ...(payload.alertId !== undefined ? { alertId: payload.alertId } : {}),
    ...(payload.targetDeviceIds !== undefined ? { targetDeviceIds: payload.targetDeviceIds } : {}),
    ...(payload.r08EncryptedEnvelope !== undefined
      ? { r08EncryptedEnvelope: payload.r08EncryptedEnvelope }
      : {}),
    ...(payload.r08KeyId !== undefined ? { r08KeyId: payload.r08KeyId } : {}),
    ...(payload.evaluatedAtIso !== undefined ? { evaluatedAtIso: payload.evaluatedAtIso } : {}),
  });
  return jsonResponse(result, 202);
}

function dispatchPostAction(
  service: OfflinePwaSyncService,
  actor: Parameters<OfflinePwaSyncService["syncDeltaBatch"]>[0],
  payload: z.infer<typeof postActionSchema>
): Response {
  switch (payload.action) {
    case "sync_delta": {
      const result = service.syncDeltaBatch(actor, {
        deviceId: payload.deviceId,
        clientCursor: payload.clientCursor,
        deltas: payload.deltas,
        ...(payload.batchId !== undefined ? { batchId: payload.batchId } : {}),
      });
      return jsonResponse(result, 200);
    }
    case "register_push":
      return handleRegisterPushAction(service, actor, payload);
    case "dispatch_alert":
      return handleDispatchAlertAction(service, actor, payload);
    case "set_degraded_mode": {
      const result = service.setDegradedMode(actor, {
        enabled: payload.enabled,
        ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
      });
      return jsonResponse(result, 200);
    }
  }
}

export async function handlePost(
  request: Request,
  service: OfflinePwaSyncService = defaultOfflinePwaSyncService
): Promise<Response> {
  const url = new URL(request.url);
  const queryTenantId = optionalQueryParam(url, "tenantId");

  const baseAuth = authenticateActor(request, queryTenantId);
  if (!baseAuth.ok) {
    return baseAuth.response;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      {
        error: "INVALID_JSON",
        message: "Request body must be valid JSON.",
      },
      400
    );
  }

  const parsed = postActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Request payload failed schema validation.",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map((segment) => String(segment)).join("."),
          message: issue.message,
        })),
      },
      400
    );
  }

  const payload = parsed.data;
  if (payload.tenantId !== undefined && payload.tenantId !== baseAuth.actor.tenantId) {
    return jsonResponse(
      {
        error: "TENANT_ISOLATION_VIOLATION",
        message: `Cross-tenant access denied for tenant '${payload.tenantId}'.`,
      },
      403
    );
  }

  try {
    return dispatchPostAction(service, baseAuth.actor, payload);
  } catch (error: unknown) {
    return handleServiceError(error);
  }
}

export function handleDelete(
  request: Request,
  service: OfflinePwaSyncService = defaultOfflinePwaSyncService
): Response {
  const url = new URL(request.url);
  const queryTenantId = optionalQueryParam(url, "tenantId");
  const deviceId = optionalQueryParam(url, "deviceId");

  const auth = authenticateActor(request, queryTenantId);
  if (!auth.ok) {
    return auth.response;
  }

  if (deviceId === undefined) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Query parameter 'deviceId' is required to revoke a push subscription.",
      },
      400
    );
  }

  try {
    const result = service.revokePushSubscription(auth.actor, deviceId);
    return jsonResponse(result, 200);
  } catch (error: unknown) {
    return handleServiceError(error);
  }
}
