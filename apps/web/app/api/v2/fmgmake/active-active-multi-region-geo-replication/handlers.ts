import { z } from "zod";
import {
  GeoReplicationError,
  RegionIdSchema,
  RegisterShardInputSchema,
  ReplicateEventInputSchema,
  SetDegradedModeInputSchema,
  TriggerFailoverInputSchema,
  defaultGeoReplicationService,
} from "../../../../../../../infra/multi-region/index";
import type {
  ActorContext,
  MultiRegionGeoReplicationService,
} from "../../../../../../../infra/multi-region/index";

const PostActionSchema = z.discriminatedUnion("action", [
  RegisterShardInputSchema.extend({
    action: z.literal("register_shard"),
    tenantId: z.string().min(1).optional(),
  }),
  ReplicateEventInputSchema.extend({
    action: z.literal("replicate_event"),
    tenantId: z.string().min(1).optional(),
  }),
  TriggerFailoverInputSchema.extend({
    action: z.literal("trigger_failover"),
    tenantId: z.string().min(1).optional(),
  }),
  SetDegradedModeInputSchema.extend({
    action: z.literal("set_degraded_mode"),
    tenantId: z.string().min(1).optional(),
  }),
]);

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

type AuthOutcome = { ok: true; actor: ActorContext } | { ok: false; response: Response };

function authenticateActor(request: Request): AuthOutcome {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles") ?? "";

  if (actorId.length === 0 || tenantId.length === 0) {
    return {
      ok: false,
      response: jsonResponse(401, {
        error: "UNAUTHORIZED",
        message: "Missing required x-actor-id or x-tenant-id header.",
      }),
    };
  }

  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return {
    ok: true,
    actor: {
      actorId,
      tenantId,
      roles,
    },
  };
}

function checkTenantIsolation(
  actor: ActorContext,
  requestedTenantId: string | null | undefined
): Response | null {
  if (
    requestedTenantId !== undefined &&
    requestedTenantId !== null &&
    requestedTenantId.trim().length > 0 &&
    requestedTenantId.trim() !== actor.tenantId
  ) {
    return jsonResponse(403, {
      error: "FORBIDDEN_CROSS_TENANT",
      message: "Cross-tenant access denied by ReBAC tenant isolation policy.",
    });
  }
  return null;
}

function mapDomainError(err: unknown): Response {
  if (err instanceof GeoReplicationError) {
    return jsonResponse(err.statusCode, {
      error: err.code,
      message: err.message,
    });
  }
  return jsonResponse(500, {
    error: "INTERNAL_ERROR",
    message: "Unexpected geo-replication error.",
  });
}

export function handleGet(
  request: Request,
  service: MultiRegionGeoReplicationService = defaultGeoReplicationService
): Response {
  const auth = authenticateActor(request);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const idorResponse = checkTenantIsolation(auth.actor, url.searchParams.get("tenantId"));
  if (idorResponse !== null) {
    return idorResponse;
  }

  try {
    const snapshot = service.getDirectorySnapshot(auth.actor.tenantId);
    return jsonResponse(200, snapshot);
  } catch (err: unknown) {
    return mapDomainError(err);
  }
}

export async function handlePost(
  request: Request,
  service: MultiRegionGeoReplicationService = defaultGeoReplicationService
): Promise<Response> {
  const auth = authenticateActor(request);
  if (!auth.ok) {
    return auth.response;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(400, {
      error: "INVALID_JSON",
      message: "Request body must be valid JSON.",
    });
  }

  if (
    typeof rawBody === "object" &&
    rawBody !== null &&
    "tenantId" in rawBody &&
    typeof rawBody.tenantId === "string"
  ) {
    const idorResponse = checkTenantIsolation(auth.actor, (rawBody as { tenantId: string }).tenantId);
    if (idorResponse !== null) {
      return idorResponse;
    }
  }

  const parsed = PostActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(400, {
      error: "VALIDATION_ERROR",
      message: "Invalid request payload.",
      issues: parsed.error.issues,
    });
  }

  const payload = parsed.data;
  const idorResponse = checkTenantIsolation(auth.actor, payload.tenantId);
  if (idorResponse !== null) {
    return idorResponse;
  }

  try {
    switch (payload.action) {
      case "register_shard": {
        const result = service.registerShard(
          auth.actor.tenantId,
          {
            region: payload.region,
            role: payload.role,
            health: payload.health,
            replicationLagMs: payload.replicationLagMs,
            rpoTargetMs: payload.rpoTargetMs,
            rtoTargetMs: payload.rtoTargetMs,
            residencyPolicy: payload.residencyPolicy,
          },
          auth.actor.actorId
        );
        return jsonResponse(201, result);
      }
      case "replicate_event": {
        const result = service.replicateEvent(
          auth.actor.tenantId,
          {
            entityKey: payload.entityKey,
            payload: payload.payload,
            sourceRegion: payload.sourceRegion,
            hlc: payload.hlc,
            targetRegions: payload.targetRegions,
          },
          auth.actor.actorId
        );
        return jsonResponse(200, result);
      }
      case "trigger_failover": {
        const result = service.triggerFailover(
          auth.actor.tenantId,
          {
            targetRegion: payload.targetRegion,
            reason: payload.reason,
            markPreviousOffline: payload.markPreviousOffline,
            observedRtoMs: payload.observedRtoMs,
          },
          auth.actor.actorId
        );
        return jsonResponse(200, result);
      }
      case "set_degraded_mode": {
        const result = service.setDegradedMode(
          auth.actor.tenantId,
          {
            enabled: payload.enabled,
            reason: payload.reason,
            flushQueueOnRecovery: payload.flushQueueOnRecovery,
          },
          auth.actor.actorId
        );
        return jsonResponse(200, result);
      }
    }
  } catch (err: unknown) {
    return mapDomainError(err);
  }
}

export function handleDelete(
  request: Request,
  service: MultiRegionGeoReplicationService = defaultGeoReplicationService
): Response {
  const auth = authenticateActor(request);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const idorResponse = checkTenantIsolation(auth.actor, url.searchParams.get("tenantId"));
  if (idorResponse !== null) {
    return idorResponse;
  }

  const regionParam = url.searchParams.get("region");
  const parsedRegion = RegionIdSchema.safeParse(regionParam);
  if (!parsedRegion.success) {
    return jsonResponse(400, {
      error: "VALIDATION_ERROR",
      message: "Query parameter 'region' is required and must be a supported region.",
    });
  }

  try {
    const result = service.deregisterShard(auth.actor.tenantId, parsedRegion.data, auth.actor.actorId);
    return jsonResponse(200, result);
  } catch (err: unknown) {
    return mapDomainError(err);
  }
}
