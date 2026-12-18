import { z } from "zod";
import {
  R22_F33_CONTRACT_VERSION,
  R22_F33_FEATURE_ID,
  defaultI18nComplianceService,
} from "../../../../../../../ux/i18n/index";
import type { ActorContext, I18nComplianceService } from "../../../../../../../ux/i18n/index";

const upsertBundleSchema = z.object({
  action: z.literal("upsert_bundle"),
  tenantId: z.string().min(1).optional(),
  locale: z.string().min(2).max(35),
  messages: z.record(z.string().min(1), z.string()),
});

const resolveSchema = z.object({
  action: z.literal("resolve"),
  tenantId: z.string().min(1).optional(),
  locale: z.string().min(2).max(35),
  region: z.string().min(2).max(16).default("EU"),
  keys: z.array(z.string().min(1)).optional(),
  params: z.record(z.string().min(1), z.union([z.string(), z.number()])).optional(),
});

const toggleDegradedSchema = z.object({
  action: z.literal("toggle_degraded"),
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
  reason: z.string().max(240).optional(),
});

const postPayloadSchema = z.discriminatedUnion("action", [
  upsertBundleSchema,
  resolveSchema,
  toggleDegradedSchema,
]);

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": R22_F33_FEATURE_ID,
      "x-contract-version": R22_F33_CONTRACT_VERSION,
    },
  });
}

function extractActorContext(request: Request): ActorContext | Response {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (actorId.length === 0 || tenantId.length === 0) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        code: "SES-1_AUTH_REQUIRED",
        message: "Missing required authentication headers: x-actor-id and x-tenant-id.",
      },
      401
    );
  }

  const roles = rolesHeader
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return { actorId, tenantId, roles };
}

function checkTenantIsolation(
  actor: ActorContext,
  requestedTenantId: string | null | undefined
): Response | null {
  if (
    requestedTenantId !== null &&
    requestedTenantId !== undefined &&
    requestedTenantId.trim().length > 0 &&
    requestedTenantId.trim() !== actor.tenantId
  ) {
    return jsonResponse(
      {
        error: "FORBIDDEN",
        code: "SES-1_CROSS_TENANT_IDOR",
        message: "Cross-tenant access is denied by ReBAC tenant isolation.",
      },
      403
    );
  }
  return null;
}

export interface RouteHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
  readonly handleDelete: (request: Request) => Promise<Response>;
}

export function createHandlers(service: I18nComplianceService = defaultI18nComplianceService): RouteHandlers {
  const handleGet = async (request: Request): Promise<Response> => {
    const actorOrError = extractActorContext(request);
    if (actorOrError instanceof Response) {
      return actorOrError;
    }

    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId");
    const idorResponse = checkTenantIsolation(actorOrError, requestedTenantId);
    if (idorResponse) {
      return idorResponse;
    }

    const region = url.searchParams.get("region") ?? "EU";
    const snapshot = service.listBundles(actorOrError.tenantId, region);
    return jsonResponse(snapshot, 200);
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const actorOrError = extractActorContext(request);
    if (actorOrError instanceof Response) {
      return actorOrError;
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse(
        {
          error: "BAD_REQUEST",
          message: "Request body must be valid JSON.",
        },
        400
      );
    }

    const parsed = postPayloadSchema.safeParse(rawBody);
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
    const idorResponse = checkTenantIsolation(actorOrError, payload.tenantId);
    if (idorResponse) {
      return idorResponse;
    }

    if (payload.action === "upsert_bundle") {
      const result = service.upsertOverrideBundle({
        tenantId: actorOrError.tenantId,
        locale: payload.locale,
        messages: payload.messages,
        actorId: actorOrError.actorId,
      });
      return jsonResponse(result, 201);
    }

    if (payload.action === "resolve") {
      const resolved = service.resolveLocalization({
        tenantId: actorOrError.tenantId,
        locale: payload.locale,
        region: payload.region,
        keys: payload.keys,
        params: payload.params,
      });
      return jsonResponse(resolved, 200);
    }

    const toggled = service.setDegradedMode(
      actorOrError.tenantId,
      payload.enabled,
      payload.reason,
      actorOrError.actorId
    );
    return jsonResponse(toggled, 200);
  };

  const handleDelete = async (request: Request): Promise<Response> => {
    const actorOrError = extractActorContext(request);
    if (actorOrError instanceof Response) {
      return actorOrError;
    }

    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId");
    const idorResponse = checkTenantIsolation(actorOrError, requestedTenantId);
    if (idorResponse) {
      return idorResponse;
    }

    const locale = url.searchParams.get("locale")?.trim() ?? "";
    if (locale.length < 2) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Query parameter 'locale' is required and must be at least 2 characters.",
        },
        400
      );
    }

    const result = service.deleteOverrideBundle(actorOrError.tenantId, locale, actorOrError.actorId);
    if (!result.deleted) {
      return jsonResponse(
        {
          error: "NOT_FOUND",
          message: `No override bundle found for locale '${result.locale}'.`,
        },
        404
      );
    }

    return jsonResponse(result, 200);
  };

  return { handleGet, handlePost, handleDelete };
}

const defaultHandlers = createHandlers();

export const handleGet = defaultHandlers.handleGet;
export const handlePost = defaultHandlers.handlePost;
export const handleDelete = defaultHandlers.handleDelete;
