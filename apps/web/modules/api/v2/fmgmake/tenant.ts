import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { logger } from "@formbricks/logger";
import { OrganizationAccessType } from "@formbricks/types/api-key";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { RequestBodyTooLargeError, parseJsonBodyWithLimit } from "@/app/lib/api/request-body";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { loggableError } from "@/lib/utils/loggable-error";
import { authenticateApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { hasOrganizationIdAndAccess } from "@/modules/api/v2/organizations/[organizationId]/lib/utils";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

const TENANT_HEADERS = [
  "x-tenant-id",
  "x-authenticated-tenant-id",
  "x-meridian-tenant-id",
  "x-resource-tenant-id",
];

const hasControlCharacters = (value: string) =>
  Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);

export const getCorrelationId = (request: Request) => {
  const id = request.headers.get("x-correlation-id");
  return id && id.length <= 128 && !hasControlCharacters(id) ? id : randomUUID();
};

const refuse = (status: number, code: string, message: string, correlationId: string) => {
  const envelope = {
    code,
    message,
    correlation_id: correlationId,
    retryable: status === 429 || status === 503,
    degraded_fallback_used: false,
  };
  return {
    ok: false as const,
    status,
    correlationId,
    envelope,
    errorResponse: NextResponse.json(
      { error: envelope },
      {
        status,
        headers: { "x-correlation-id": correlationId, "cache-control": "no-store" },
      }
    ),
  };
};

// A tenant hint may narrow the verified API key's scope. It can never establish that scope.
export const authorizeTenant = async (request: Request) => {
  const correlationId = getCorrelationId(request);
  const headers = request.headers;
  if (
    [...TENANT_HEADERS, "authorization", "x-api-key", "x-correlation-id", "idempotency-key"].some((name) =>
      hasControlCharacters(headers.get(name) ?? "")
    )
  ) {
    return refuse(400, "INVALID_HEADER_CONTROL_CHARS", "Invalid header", correlationId);
  }
  if (headers.has("authorization") && headers.has("x-api-key")) {
    return refuse(400, "AMBIGUOUS_CREDENTIALS", "Provide a single API key", correlationId);
  }
  try {
    const key = await authenticateApiKeyFromHeaders(headers, { allowOrganizationOnlyApiKey: true });
    if (!key) {
      return refuse(401, "UNAUTHORIZED_TENANT", "A valid API key is required", correlationId);
    }
    await applyRateLimit(rateLimitConfigs.api.v2, key.apiKeyId);
    const tenantId = key.organizationId;
    if (TENANT_HEADERS.some((name) => headers.has(name) && headers.get(name)?.trim() !== tenantId)) {
      return refuse(403, "IDOR_TENANT_MISMATCH", "Tenant does not match the API key", correlationId);
    }
    const access = request.method === "GET" ? OrganizationAccessType.Read : OrganizationAccessType.Write;
    const allowed = await withAuthorizationSurface("api_v2", () =>
      hasOrganizationIdAndAccess(tenantId, key, access)
    );
    if (!allowed) {
      return refuse(403, "FORBIDDEN", "Insufficient organization permissions", correlationId);
    }
    return { ok: true as const, tenantId, correlationId };
  } catch (error) {
    if (error instanceof TooManyRequestsError) {
      return refuse(429, "RATE_LIMITED", "Request limit reached", correlationId);
    }
    logger.error({ error: loggableError(error), correlationId }, "FmgMake organization authorization failed");
    return refuse(503, "OWN19_PROVIDER_UNAVAILABLE", "Authorization unavailable", correlationId);
  }
};

const MAX_JSON_DEPTH = 32;

// Reject nested or NUL-bearing data before hashing, storing or sending it to an adapter.
const bounded = (value: unknown, depth = 0): boolean => {
  if (depth > MAX_JSON_DEPTH) return false;
  if (typeof value === "string") return !value.includes("\u0000");
  if (value === null || typeof value !== "object") return true;
  return Object.entries(value).every(([key, child]) => !key.includes("\u0000") && bounded(child, depth + 1));
};

export const readTenantBody = async (request: Request, correlationId: string) => {
  try {
    const body = await parseJsonBodyWithLimit(request);
    if (!bounded(body)) {
      return refuse(
        422,
        "INVALID_JSON_VALUE",
        "JSON exceeds 32 levels or contains a NUL character",
        correlationId
      );
    }
    return { ok: true as const, body };
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return refuse(413, "PAYLOAD_TOO_LARGE", error.message, correlationId);
    }
    return refuse(400, "INVALID_JSON", "Request body must be valid JSON", correlationId);
  }
};
