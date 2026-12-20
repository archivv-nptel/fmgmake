import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { type Batch4HandlerDeps } from "./auth-resolver";
import { StoragePartitionError } from "./f17-storage-partition";
import { E2eeVaultError } from "./f18-e2ee-vault";
import { OnboardingStateError } from "./f19-onboarding";
import { BillingMeteringError } from "./f20-billing-metering";
import {
  ApiKeyGrantCreateSchema,
  ApiKeyGrantRevokeSchema,
  BillingMeterInputSchema,
  BillingPlanChangeSchema,
  DegradedToggleSchema,
  E2eeVaultPostSchema,
  OnboardingAdvanceSchema,
  PartitionPlanSchema,
  PartitionStatusUpdateSchema,
} from "./schemas";

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

interface CachedResponse {
  readonly status: number;
  readonly body: unknown;
}

const idempotencyCache = new Map<string, CachedResponse>();

function jsonNoStore(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorJson(code: string, message: string, status: number): Response {
  return jsonNoStore({ ok: false, error: { code, message } }, status);
}

function rolesForMethod(method: string, writeRequiresAdmin = false): readonly FmgMakeRole[] {
  if (method === "GET") return READ_ROLES;
  if (method === "DELETE" || writeRequiresAdmin) return ADMIN_ROLES;
  return WRITE_ROLES;
}

function pickResolver(request: Request, deps: Batch4HandlerDeps): PrincipalResolver {
  const requestedOrgId = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  if (deps.resolvePrincipalForOrg) {
    return deps.resolvePrincipalForOrg(requestedOrgId);
  }
  return deps.resolvePrincipal;
}

function paginateItems<T>(items: readonly T[], url: URL): { items: T[]; nextCursor: string | null } {
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
  const cursorRaw = Number.parseInt(url.searchParams.get("cursor") ?? "0", 10);
  const offset = Number.isFinite(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0;
  const slice = items.slice(offset, offset + limit);
  const nextCursor = offset + limit < items.length ? String(offset + limit) : null;
  return { items: [...slice], nextCursor };
}

async function withIdempotency(
  request: Request,
  tenantId: string,
  scope: string,
  run: () => Promise<CachedResponse>
): Promise<Response> {
  const key = request.headers.get("idempotency-key")?.trim();
  if (!key) {
    const result = await run();
    return jsonNoStore(result.body, result.status);
  }
  const cacheKey = `${tenantId}:${scope}:${key}`;
  const cached = idempotencyCache.get(cacheKey);
  if (cached) {
    return jsonNoStore(cached.body, cached.status, { "x-idempotency-replay": "true" });
  }
  const result = await run();
  if (result.status >= 200 && result.status < 300) {
    idempotencyCache.set(cacheKey, result);
  }
  return jsonNoStore(result.body, result.status);
}

async function readJsonBody(
  request: Request
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    return { ok: true, data: await request.json() };
  } catch {
    return {
      ok: false,
      response: errorJson("INVALID_JSON", "Request body must be valid JSON", 400),
    };
  }
}

async function handleSdkGrantsGet(url: URL, tenantId: string, deps: Batch4HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.sdkGrants.getGrantById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "API key grant not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F16", item }, 200);
  }
  const revokedParam = url.searchParams.get("revoked");
  const revokedFilter = revokedParam === null ? undefined : revokedParam === "true";
  const data = await deps.services.sdkGrants.listGrants(tenantId, revokedFilter);
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F16",
      contract: "Core-Unique",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleSdkGrantsPost(
  request: Request,
  tenantId: string,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = ApiKeyGrantCreateSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  return withIdempotency(request, tenantId, "f16-sdk-grants", async () => {
    const result = await deps.services.sdkGrants.issueGrant(tenantId, parsed.data);
    return { status: 201, body: { ok: true, feature: "R22-F16", contract: "Core-Unique", data: result } };
  });
}

async function handleSdkGrantsPatch(
  request: Request,
  tenantId: string,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const toggle = DegradedToggleSchema.safeParse(body.data);
  if (toggle.success) {
    deps.services.sdkGrants.setDegraded(tenantId, toggle.data.degraded);
    return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
  }
  const parsed = ApiKeyGrantRevokeSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  const revoked = await deps.services.sdkGrants.revokeGrant(tenantId, parsed.data.grantId);
  if (!revoked) {
    return errorJson("GRANT_NOT_FOUND", "API key grant not found for tenant", 404);
  }
  return jsonNoStore({ ok: true, feature: "R22-F16", data: revoked }, 200);
}

export async function handleSdkGrantsRequest(request: Request, deps: Batch4HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method, method !== "GET"),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleSdkGrantsGet(url, auth.principal.tenantId, deps);
  if (method === "POST") return handleSdkGrantsPost(request, auth.principal.tenantId, deps);
  if (method === "PATCH") return handleSdkGrantsPatch(request, auth.principal.tenantId, deps);
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.sdkGrants.deleteGrant(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handlePartitionGet(url: URL, tenantId: string, deps: Batch4HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.storagePartition.getPartitionById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Storage partition not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F17", item }, 200);
  }
  const data = await deps.services.storagePartition.listPartitions(
    tenantId,
    url.searchParams.get("status") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F17",
      contract: "Core-Unique",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handlePartitionWrite(
  request: Request,
  tenantId: string,
  method: string,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  try {
    if (method === "POST") {
      const parsed = PartitionPlanSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
      }
      return await withIdempotency(request, tenantId, "f17-storage-partition", async () => {
        const result = await deps.services.storagePartition.planAndRegisterPartition(tenantId, parsed.data);
        return {
          status: 201,
          body: { ok: true, feature: "R22-F17", contract: "Core-Unique", data: result },
        };
      });
    }
    const toggle = DegradedToggleSchema.safeParse(body.data);
    if (toggle.success) {
      deps.services.storagePartition.setDegraded(tenantId, toggle.data.degraded);
      return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
    }
    const parsed = PartitionStatusUpdateSchema.safeParse(body.data);
    if (!parsed.success) {
      return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    const updated = await deps.services.storagePartition.transitionStatus(
      tenantId,
      parsed.data.partitionId,
      parsed.data.status
    );
    return jsonNoStore({ ok: true, feature: "R22-F17", data: updated }, 200);
  } catch (error) {
    if (error instanceof StoragePartitionError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleStoragePartitionRequest(
  request: Request,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handlePartitionGet(url, auth.principal.tenantId, deps);
  if (method === "POST" || method === "PATCH") {
    return handlePartitionWrite(request, auth.principal.tenantId, method, deps);
  }
  if (method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorJson("MISSING_ID", "id query parameter is required", 400);
    const deleted = await deps.services.storagePartition.deletePartition(auth.principal.tenantId, id);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleE2eeGet(url: URL, tenantId: string, deps: Batch4HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.e2eeVault.getAuditEntryById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Vault audit entry not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F18", item }, 200);
  }
  const data = await deps.services.e2eeVault.listAuditLedger(
    tenantId,
    url.searchParams.get("vaultItemKey") ?? undefined
  );
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F18",
      contract: "OWN-19",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleE2eePost(
  request: Request,
  tenantId: string,
  actorId: string,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = E2eeVaultPostSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  try {
    if (parsed.data.action === "seal") {
      const payload = parsed.data;
      return await withIdempotency(request, tenantId, "f18-e2ee-seal", async () => {
        const result = await deps.services.e2eeVault.sealSecret(tenantId, actorId, payload);
        return { status: 201, body: { ok: true, feature: "R22-F18", contract: "OWN-19", data: result } };
      });
    }
    const result = await deps.services.e2eeVault.unsealSecret(tenantId, actorId, parsed.data);
    return jsonNoStore({ ok: true, feature: "R22-F18", contract: "OWN-19", data: result }, 200);
  } catch (error) {
    if (error instanceof E2eeVaultError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleE2eeVaultRequest(request: Request, deps: Batch4HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method, method === "PATCH"),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleE2eeGet(url, auth.principal.tenantId, deps);
  if (method === "POST") {
    return handleE2eePost(request, auth.principal.tenantId, auth.principal.actorId, deps);
  }
  if (method === "PATCH") {
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = DegradedToggleSchema.safeParse(body.data);
    if (!parsed.success) {
      return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    deps.services.e2eeVault.setDegraded(auth.principal.tenantId, parsed.data.degraded);
    return jsonNoStore({ ok: true, tenantId: auth.principal.tenantId, degraded: parsed.data.degraded }, 200);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleOnboardingGet(url: URL, tenantId: string, deps: Batch4HandlerDeps): Promise<Response> {
  const userId = url.searchParams.get("userId")?.trim() || url.searchParams.get("id")?.trim();
  if (userId) {
    const item = await deps.services.onboarding.getProgressByUserId(tenantId, userId);
    if (!item) return errorJson("NOT_FOUND", "Onboarding progress not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F19", item }, 200);
  }
  const data = await deps.services.onboarding.listProgress(tenantId);
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F19",
      contract: "Core-Unique",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleOnboardingWrite(
  request: Request,
  tenantId: string,
  method: string,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  if (method === "PATCH") {
    const toggle = DegradedToggleSchema.safeParse(body.data);
    if (!toggle.success) {
      return errorJson("VALIDATION_ERROR", toggle.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    deps.services.onboarding.setDegraded(tenantId, toggle.data.degraded);
    return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
  }
  const parsed = OnboardingAdvanceSchema.safeParse(body.data);
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
  }
  try {
    return await withIdempotency(request, tenantId, "f19-onboarding", async () => {
      const result = await deps.services.onboarding.advanceProgress(tenantId, parsed.data);
      return { status: 201, body: { ok: true, feature: "R22-F19", contract: "Core-Unique", data: result } };
    });
  } catch (error) {
    if (error instanceof OnboardingStateError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleOnboardingRequest(request: Request, deps: Batch4HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleOnboardingGet(url, auth.principal.tenantId, deps);
  if (method === "POST" || method === "PATCH") {
    return handleOnboardingWrite(request, auth.principal.tenantId, method, deps);
  }
  if (method === "DELETE") {
    const userId = url.searchParams.get("userId");
    if (!userId) return errorJson("MISSING_USER_ID", "userId query parameter is required", 400);
    const deleted = await deps.services.onboarding.resetProgress(auth.principal.tenantId, userId);
    return jsonNoStore({ ok: true, deleted }, deleted ? 200 : 404);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}

async function handleBillingGet(url: URL, tenantId: string, deps: Batch4HandlerDeps): Promise<Response> {
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.billingMetering.getEntitlementById(tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Billing entitlement not found.", 404);
    return jsonNoStore({ ok: true, feature: "R22-F20", item }, 200);
  }
  const data = await deps.services.billingMetering.listEntitlements(tenantId);
  const page = paginateItems(data.records, url);
  return jsonNoStore(
    {
      ok: true,
      feature: "R22-F20",
      contract: "OWN-14",
      data: { ...data, records: page.items, nextCursor: page.nextCursor },
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200
  );
}

async function handleBillingWrite(
  request: Request,
  tenantId: string,
  method: string,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  try {
    if (method === "POST") {
      const parsed = BillingMeterInputSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
      }
      return await withIdempotency(request, tenantId, "f20-billing", async () => {
        const result = await deps.services.billingMetering.recordUsage(tenantId, parsed.data);
        return { status: 201, body: { ok: true, feature: "R22-F20", contract: "OWN-14", data: result } };
      });
    }
    const toggle = DegradedToggleSchema.safeParse(body.data);
    if (toggle.success) {
      deps.services.billingMetering.setDegraded(tenantId, toggle.data.degraded);
      return jsonNoStore({ ok: true, tenantId, degraded: toggle.data.degraded }, 200);
    }
    const parsed = BillingPlanChangeSchema.safeParse(body.data);
    if (!parsed.success) {
      return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload", 400);
    }
    const updated = await deps.services.billingMetering.changePlan(tenantId, parsed.data);
    return jsonNoStore({ ok: true, feature: "R22-F20", data: updated }, 200);
  } catch (error) {
    if (error instanceof BillingMeteringError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleBillingMeteringRequest(
  request: Request,
  deps: Batch4HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: rolesForMethod(method, method === "PATCH"),
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (method === "GET") return handleBillingGet(url, auth.principal.tenantId, deps);
  if (method === "POST" || method === "PATCH") {
    return handleBillingWrite(request, auth.principal.tenantId, method, deps);
  }
  return errorJson("METHOD_NOT_ALLOWED", "Method not allowed", 405);
}
