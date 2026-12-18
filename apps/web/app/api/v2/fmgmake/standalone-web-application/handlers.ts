import { z } from "zod";
import {
  ConfigureShellInputSchema,
  EvaluateVitalsInputSchema,
  SetDegradedModeInputSchema,
  StandaloneWebError,
  StandaloneWebService,
  UpgradeTierInputSchema,
} from "../../../../../../../core/standalone-web/index";
import type { ActorContext } from "../../../../../../../core/standalone-web/index";

export const defaultStandaloneWebService = new StandaloneWebService();

const PostActionSchema = z.discriminatedUnion("action", [
  ConfigureShellInputSchema.extend({
    action: z.literal("configure_shell"),
  }),
  EvaluateVitalsInputSchema.extend({
    action: z.literal("evaluate_vitals"),
  }),
  UpgradeTierInputSchema.extend({
    action: z.literal("upgrade_tier"),
  }),
  SetDegradedModeInputSchema.extend({
    action: z.literal("set_degraded_mode"),
  }),
]);

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractActorContext(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (!actorId || !tenantId || !rawRoles) {
    throw new StandaloneWebError(
      "UNAUTHORIZED_MISSING_HEADERS",
      401,
      "Missing required authentication headers: x-actor-id, x-tenant-id, x-actor-roles."
    );
  }

  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  if (roles.length === 0) {
    throw new StandaloneWebError(
      "UNAUTHORIZED_EMPTY_ROLES",
      401,
      "Header x-actor-roles must contain at least one role."
    );
  }

  return { actorId, tenantId, roles };
}

function handleError(error: unknown): Response {
  if (error instanceof StandaloneWebError) {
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
        code: "INTERNAL_SERVER_ERROR",
        message: "Unexpected error while processing standalone web request.",
      },
    },
    500
  );
}

export async function handleGet(
  request: Request,
  service: StandaloneWebService = defaultStandaloneWebService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
    const manifest = service.getShellManifest(actor, requestedTenantId);

    return jsonResponse(
      {
        manifest,
        routeRegistry: manifest.routes,
        vitalsBudgetStatus: manifest.vitalsBudget,
      },
      200
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: StandaloneWebService = defaultStandaloneWebService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const queryTenantId = url.searchParams.get("tenantId") ?? undefined;

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400
      );
    }

    const parsed = PostActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request payload failed schema validation.",
            issues: parsed.error.issues,
          },
        },
        400
      );
    }

    const payload = parsed.data;
    const effectiveTenantId = payload.tenantId ?? queryTenantId;

    switch (payload.action) {
      case "configure_shell": {
        const result = service.configureShell(actor, {
          tenantId: effectiveTenantId,
          appTitle: payload.appTitle,
          customTokens: payload.customTokens,
          disabledRoutes: payload.disabledRoutes,
        });
        return jsonResponse(result, 200);
      }
      case "evaluate_vitals": {
        const result = service.evaluateVitals(actor, {
          tenantId: effectiveTenantId,
          lcpMs: payload.lcpMs,
          cls: payload.cls,
          inpMs: payload.inpMs,
          wcagCriticalViolations: payload.wcagCriticalViolations,
          measuredAt: payload.measuredAt,
        });
        return jsonResponse(result, 200);
      }
      case "upgrade_tier": {
        const result = service.upgradeTier(actor, {
          tenantId: effectiveTenantId,
          targetTier: payload.targetTier,
          billingMonths: payload.billingMonths,
        });
        return jsonResponse(result, 200);
      }
      case "set_degraded_mode": {
        const result = service.setDegradedMode(actor, {
          tenantId: effectiveTenantId,
          active: payload.active,
          reason: payload.reason,
        });
        return jsonResponse(result, 200);
      }
    }
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  service: StandaloneWebService = defaultStandaloneWebService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const resetTarget = url.searchParams.get("reset");
    const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;

    if (resetTarget !== "tokens") {
      return jsonResponse(
        {
          error: {
            code: "INVALID_RESET_TARGET",
            message: "Query parameter ?reset=tokens is required.",
          },
        },
        400
      );
    }

    const result = service.resetCustomTokens(actor, requestedTenantId);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
