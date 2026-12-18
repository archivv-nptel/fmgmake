import { z } from "zod";
import {
  CREDIT_PLANS,
  PEER_REPOS,
  PlatformIntegrationError,
  defaultPlatformAdapter,
} from "../../../../../../../core/platform-integration";
import type {
  PeerRepoId,
  PlatformAdapter,
  RebacActorContext,
} from "../../../../../../../core/platform-integration";

const peerRepoSchema = z.enum(PEER_REPOS);
const creditPlanSchema = z.enum(CREDIT_PLANS);

const bootstrapActionSchema = z.object({
  action: z.literal("bootstrap_adapter"),
  tenantId: z.string().min(1).optional(),
  oidcToken: z.string().min(1),
  peerRepos: z.array(peerRepoSchema).min(1).optional(),
  planTier: creditPlanSchema.optional(),
  l1UsedCredits: z.number().nonnegative().optional(),
  billingCycle: z.string().min(1).optional(),
});

const routeCloudEventActionSchema = z.object({
  action: z.literal("route_cloudevent"),
  tenantId: z.string().min(1).optional(),
  eventId: z.string().min(1),
  type: z.string().min(1),
  subject: z.string().min(1),
  targetPeer: peerRepoSchema,
  hopOverheadMs: z.number().nonnegative(),
  data: z.record(z.string(), z.unknown()).default({}),
});

const runChaosDrillActionSchema = z.object({
  action: z.literal("run_chaos_drill"),
  tenantId: z.string().min(1).optional(),
  targetPeer: peerRepoSchema,
  faultType: z.enum(["peer_unreachable", "latency_spike", "p1_bus_unavailable"]),
  simulatedLatencyMs: z.number().nonnegative().optional(),
});

const setDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
  reason: z.string().min(1),
});

const postBodySchema = z.discriminatedUnion("action", [
  bootstrapActionSchema,
  routeCloudEventActionSchema,
  runChaosDrillActionSchema,
  setDegradedModeActionSchema,
]);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function extractActorContext(
  request: Request
):
  | { readonly ok: true; readonly actor: RebacActorContext }
  | { readonly ok: false; readonly response: Response } {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (actorId.length === 0 || tenantId.length === 0 || rawRoles.length === 0) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "UNAUTHORIZED",
          message: "Missing required ReBAC authentication headers: x-actor-id, x-tenant-id, x-actor-roles.",
        },
        401
      ),
    };
  }

  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0)
    .toSorted();

  if (roles.length === 0) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "UNAUTHORIZED",
          message: "Header x-actor-roles must contain at least one role.",
        },
        401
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

function checkTenantIdor(
  actor: RebacActorContext,
  requestedTenantId: string | null | undefined
): Response | null {
  if (
    requestedTenantId !== undefined &&
    requestedTenantId !== null &&
    requestedTenantId.trim().length > 0 &&
    requestedTenantId.trim() !== actor.tenantId
  ) {
    return jsonResponse(
      {
        error: "FORBIDDEN_TENANT_IDOR",
        message: `Cross-tenant access denied for tenant "${requestedTenantId.trim()}".`,
      },
      403
    );
  }
  return null;
}

function handleDomainError(error: unknown): Response {
  if (error instanceof PlatformIntegrationError) {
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
      error: "INTERNAL_ERROR",
      message: "Unexpected error processing platform integration request.",
    },
    500
  );
}

export function handleGet(request: Request, adapter: PlatformAdapter = defaultPlatformAdapter): Response {
  const auth = extractActorContext(request);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const idorResponse = checkTenantIdor(auth.actor, url.searchParams.get("tenantId"));
  if (idorResponse !== null) {
    return idorResponse;
  }

  const snapshot = adapter.getSnapshot(auth.actor);
  return jsonResponse(snapshot, 200);
}

function dispatchPostAction(
  adapter: PlatformAdapter,
  actor: Parameters<PlatformAdapter["bootstrap"]>[0],
  payload: z.infer<typeof postBodySchema>
): Response {
  switch (payload.action) {
    case "bootstrap_adapter": {
      const result = adapter.bootstrap(actor, {
        oidcToken: payload.oidcToken,
        ...(payload.peerRepos !== undefined ? { peerRepos: payload.peerRepos } : {}),
        ...(payload.planTier !== undefined ? { planTier: payload.planTier } : {}),
        ...(payload.l1UsedCredits !== undefined ? { l1UsedCredits: payload.l1UsedCredits } : {}),
        ...(payload.billingCycle !== undefined ? { billingCycle: payload.billingCycle } : {}),
      });
      return jsonResponse({ action: payload.action, result }, 200);
    }
    case "route_cloudevent": {
      const result = adapter.routeCloudEvent(actor, {
        eventId: payload.eventId,
        type: payload.type,
        subject: payload.subject,
        targetPeer: payload.targetPeer,
        hopOverheadMs: payload.hopOverheadMs,
        data: payload.data,
      });
      return jsonResponse({ action: payload.action, result }, 200);
    }
    case "run_chaos_drill": {
      const result = adapter.runChaosDrill(actor, {
        targetPeer: payload.targetPeer,
        faultType: payload.faultType,
        ...(payload.simulatedLatencyMs !== undefined
          ? { simulatedLatencyMs: payload.simulatedLatencyMs }
          : {}),
      });
      return jsonResponse({ action: payload.action, result }, 200);
    }
    case "set_degraded_mode": {
      const result = adapter.setDegradedMode(actor, {
        enabled: payload.enabled,
        reason: payload.reason,
      });
      return jsonResponse({ action: payload.action, result }, 200);
    }
  }
}

export async function handlePost(
  request: Request,
  adapter: PlatformAdapter = defaultPlatformAdapter
): Promise<Response> {
  const auth = extractActorContext(request);
  if (!auth.ok) {
    return auth.response;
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

  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid request payload.",
        issues: parsed.error.issues,
      },
      400
    );
  }

  const payload = parsed.data;
  const idorResponse = checkTenantIdor(auth.actor, payload.tenantId);
  if (idorResponse !== null) {
    return idorResponse;
  }

  try {
    return dispatchPostAction(adapter, auth.actor, payload);
  } catch (error) {
    return handleDomainError(error);
  }
}

export function handleDelete(request: Request, adapter: PlatformAdapter = defaultPlatformAdapter): Response {
  const auth = extractActorContext(request);
  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const idorResponse = checkTenantIdor(auth.actor, url.searchParams.get("tenantId"));
  if (idorResponse !== null) {
    return idorResponse;
  }

  const rawPeerRepo = url.searchParams.get("peerRepo");
  const parsedPeer = peerRepoSchema.safeParse(rawPeerRepo);
  if (!parsedPeer.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: `Query parameter "peerRepo" must be one of: ${PEER_REPOS.join(", ")}.`,
      },
      400
    );
  }

  try {
    const peerRepo: PeerRepoId = parsedPeer.data;
    const result = adapter.unbindPeer(auth.actor, peerRepo);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleDomainError(error);
  }
}
