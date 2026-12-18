import { z } from "zod";
import {
  FederationServiceError,
  MIN_K_ANONYMITY,
  getDefaultFederationService,
} from "../../../../../../../enterprise/federation";
import type {
  FederationActor,
  FederationMarketplaceService,
} from "../../../../../../../enterprise/federation";

const metricSummarySchema = z.object({
  metricKey: z.string().min(1),
  cohortCount: z.number().int().min(1),
  meanValue: z.number().finite(),
  p50Value: z.number().finite(),
  p95Value: z.number().finite(),
});

const publishListingSchema = z.object({
  action: z.literal("publish_listing"),
  ownerTenantId: z.string().min(1),
  title: z.string().min(1).max(160),
  domain: z.string().min(1).max(80),
  description: z.string().min(1).max(1000),
  minK: z.number().int().min(MIN_K_ANONYMITY),
  recordCount: z.number().int().min(MIN_K_ANONYMITY),
  piiScrubbed: z.boolean(),
  piiScrubProof: z.string().min(1),
  scrubbedFields: z.array(z.string().min(1)).min(1),
  metrics: z.array(metricSummarySchema).min(1),
});

const grantFederationSchema = z.object({
  action: z.literal("grant_federation"),
  listingId: z.string().min(1),
  consumerTenantId: z.string().min(1),
  providerConsent: z.boolean(),
  consumerConsent: z.boolean(),
  ttlSeconds: z.number().int().min(60).max(31_536_000),
});

const queryCleanRoomSchema = z.object({
  action: z.literal("query_cleanroom"),
  listingId: z.string().min(1),
  linkId: z.string().min(1).optional(),
  minK: z.number().int().min(MIN_K_ANONYMITY).optional(),
  metricKeys: z.array(z.string().min(1)).optional(),
});

const setDegradedModeSchema = z.object({
  action: z.literal("set_degraded_mode"),
  enabled: z.boolean(),
  reason: z.string().min(1).max(240).optional(),
});

const postBodySchema = z.discriminatedUnion("action", [
  publishListingSchema,
  grantFederationSchema,
  queryCleanRoomSchema,
  setDegradedModeSchema,
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function errorResponse(code: string, message: string, status: number, details?: unknown): Response {
  const payload =
    details === undefined ? { error: { code, message } } : { error: { code, message, details } };
  return jsonResponse(payload, status);
}

function extractActor(request: Request): FederationActor | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (actorId.length === 0 || tenantId.length === 0) {
    return null;
  }

  const rawRoles = request.headers.get("x-actor-roles") ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return { actorId, tenantId, roles };
}

function handleServiceError(error: unknown): Response {
  if (error instanceof FederationServiceError) {
    return errorResponse(error.code, error.message, error.statusCode);
  }
  return errorResponse(
    "INTERNAL_ERROR",
    "An unexpected error occurred while processing the federation request.",
    500
  );
}

export function handleGet(
  request: Request,
  service: FederationMarketplaceService = getDefaultFederationService()
): Response {
  const actor = extractActor(request);
  if (actor === null) {
    return errorResponse(
      "UNAUTHORIZED",
      "Missing required authentication headers: x-actor-id and x-tenant-id.",
      401
    );
  }

  try {
    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
    const overview = service.getOverview(actor, requestedTenantId);
    return jsonResponse(overview, 200);
  } catch (error) {
    return handleServiceError(error);
  }
}

export async function handlePost(
  request: Request,
  service: FederationMarketplaceService = getDefaultFederationService()
): Promise<Response> {
  const actor = extractActor(request);
  if (actor === null) {
    return errorResponse(
      "UNAUTHORIZED",
      "Missing required authentication headers: x-actor-id and x-tenant-id.",
      401
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Request body must be valid JSON.", 400);
  }

  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    return errorResponse("VALIDATION_ERROR", "Request payload failed validation.", 400, issues);
  }

  const payload = parsed.data;

  try {
    switch (payload.action) {
      case "publish_listing": {
        const outcome = service.publishListing(actor, {
          ownerTenantId: payload.ownerTenantId,
          title: payload.title,
          domain: payload.domain,
          description: payload.description,
          minK: payload.minK,
          recordCount: payload.recordCount,
          piiScrubbed: payload.piiScrubbed,
          piiScrubProof: payload.piiScrubProof,
          scrubbedFields: payload.scrubbedFields,
          metrics: payload.metrics,
        });
        return jsonResponse(outcome, 201);
      }
      case "grant_federation": {
        const outcome = service.grantFederation(actor, {
          listingId: payload.listingId,
          consumerTenantId: payload.consumerTenantId,
          providerConsent: payload.providerConsent,
          consumerConsent: payload.consumerConsent,
          ttlSeconds: payload.ttlSeconds,
        });
        return jsonResponse(outcome, 201);
      }
      case "query_cleanroom": {
        const outcome = service.queryCleanRoom(actor, {
          listingId: payload.listingId,
          ...(payload.linkId === undefined ? {} : { linkId: payload.linkId }),
          ...(payload.minK === undefined ? {} : { minK: payload.minK }),
          ...(payload.metricKeys === undefined ? {} : { metricKeys: payload.metricKeys }),
        });
        return jsonResponse(outcome, 200);
      }
      case "set_degraded_mode": {
        const outcome = service.setDegradedMode(actor, {
          enabled: payload.enabled,
          ...(payload.reason === undefined ? {} : { reason: payload.reason }),
        });
        return jsonResponse(outcome, 200);
      }
    }
  } catch (error) {
    return handleServiceError(error);
  }
}

export function handleDelete(
  request: Request,
  service: FederationMarketplaceService = getDefaultFederationService()
): Response {
  const actor = extractActor(request);
  if (actor === null) {
    return errorResponse(
      "UNAUTHORIZED",
      "Missing required authentication headers: x-actor-id and x-tenant-id.",
      401
    );
  }

  const url = new URL(request.url);
  const linkId = url.searchParams.get("linkId")?.trim() ?? "";
  if (linkId.length === 0) {
    return errorResponse("VALIDATION_ERROR", "Missing required query parameter: linkId.", 400);
  }

  const reason = url.searchParams.get("reason")?.trim();

  try {
    const outcome = service.revokeFederation(actor, {
      linkId,
      ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
    });
    return jsonResponse(outcome, 200);
  } catch (error) {
    return handleServiceError(error);
  }
}
