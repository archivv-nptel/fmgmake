import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { getRegionalShardById, processMultiRegionGeoReplication } from "./f36-multi-region";
import {
  getFederationLinkById,
  listTenantRecentFederationEvents,
  processFederationHandshake,
} from "./f37-federation";
import { getStandaloneWebWorkspaceById, processStandaloneWebWorkspace } from "./f38-standalone-web";
import { getDesktopVaultSyncById, processDesktopVaultSync } from "./f39-desktop-app";
import {
  F40DomainError,
  getPlatformIntegrationById,
  processPlatformIntegration,
} from "./f40-platform-integration";
import type { Batch8Repositories } from "./prisma-repositories";
import {
  BATCH8_CONTRACTS,
  f36MultiRegionInputSchema,
  f37FederationInputSchema,
  f38StandaloneWebInputSchema,
  f39DesktopAppInputSchema,
  f40PlatformIntegrationInputSchema,
  listQuerySchema,
} from "./schemas";

export interface Batch8HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch8Repositories;
  readonly signingSecret: string;
  readonly encryptionSecret: string;
}

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "analyst", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

interface CachedResponse {
  readonly status: number;
  readonly body: unknown;
}

const idempotencyCache = new Map<string, CachedResponse>();

function jsonNoStore(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorJson(code: string, message: string, status: number): Response {
  return jsonNoStore({ ok: false, error: { code, message } }, status);
}

function pickResolver(request: Request, deps: Batch8HandlerDeps): PrincipalResolver {
  const requestedOrgId = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  if (deps.resolvePrincipalForOrg) {
    return deps.resolvePrincipalForOrg(requestedOrgId);
  }
  return deps.resolvePrincipal;
}

function parseListLimit(request: Request): number {
  const url = new URL(request.url);
  const parsed = listQuerySchema.safeParse({ limit: url.searchParams.get("limit") ?? undefined });
  return parsed.success ? parsed.data.limit : 25;
}

function paginateItems<T>(items: readonly T[], url: URL): { items: T[]; nextCursor: string | null } {
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "25", 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 25;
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

async function parseJsonBody(
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly response: Response }
> {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: errorJson("INVALID_JSON", "Invalid JSON request body", 400),
    };
  }
}

function readRequestedTenantId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const value = (payload as Record<string, unknown>).tenantId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

async function authorizeBatch8Request(
  request: Request,
  deps: Batch8HandlerDeps,
  requiredRoles: readonly FmgMakeRole[],
  requestedTenantId?: string
) {
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles,
    requestedTenantId,
  });
  if (!auth.ok) {
    return { ok: false as const, response: buildAuthErrorResponse(auth) };
  }
  if (auth.principal.roles.length === 0) {
    return {
      ok: false as const,
      response: errorJson("FORBIDDEN_ROLE", "Actor has no assigned RBAC roles", 403),
    };
  }
  return { ok: true as const, principal: auth.principal };
}

export async function handleF36Get(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch8Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getRegionalShardById(auth.principal.tenantId, id, deps.repositories.f36);
    if (!item) return errorJson("NOT_FOUND", "Regional shard record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH8_CONTRACTS.f36, item });
  }
  const allItems = await deps.repositories.f36.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH8_CONTRACTS.f36,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF36Post(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch8Request(
    request,
    deps,
    ADMIN_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f36MultiRegionInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f36-multi-region", async () => {
    const result = await processMultiRegionGeoReplication({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      signingSecret: deps.signingSecret,
      repository: deps.repositories.f36,
    });
    return { status: 201, body: { contract: BATCH8_CONTRACTS.f36, ...result } };
  });
}

export async function handleF37Get(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch8Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getFederationLinkById(auth.principal.tenantId, id, deps.repositories.f37);
    if (!item) return errorJson("NOT_FOUND", "Federation link record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH8_CONTRACTS.f37, item });
  }
  const limit = parseListLimit(request);
  const allItems = await deps.repositories.f37.listByTenant(auth.principal.tenantId, Math.max(limit, 100));
  const page = paginateItems(allItems, url);
  const recentEvents = await listTenantRecentFederationEvents(
    auth.principal.tenantId,
    limit,
    deps.repositories.f37
  );
  return jsonNoStore({
    contract: BATCH8_CONTRACTS.f37,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
    recentEvents,
  });
}

export async function handleF37Post(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch8Request(
    request,
    deps,
    ADMIN_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f37FederationInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f37-federation", async () => {
    const result = await processFederationHandshake({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      signingSecret: deps.signingSecret,
      repository: deps.repositories.f37,
    });
    return { status: 201, body: { contract: BATCH8_CONTRACTS.f37, ...result } };
  });
}

export async function handleF38Get(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch8Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getStandaloneWebWorkspaceById(auth.principal.tenantId, id, deps.repositories.f38);
    if (!item) return errorJson("NOT_FOUND", "Standalone web workspace record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH8_CONTRACTS.f38, item });
  }
  const allItems = await deps.repositories.f38.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH8_CONTRACTS.f38,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF38Post(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch8Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f38StandaloneWebInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f38-standalone-web", async () => {
    const result = await processStandaloneWebWorkspace({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      repository: deps.repositories.f38,
    });
    return { status: 201, body: { contract: BATCH8_CONTRACTS.f38, ...result } };
  });
}

export async function handleF39Get(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch8Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getDesktopVaultSyncById(auth.principal.tenantId, id, deps.repositories.f39);
    if (!item) return errorJson("NOT_FOUND", "Desktop vault sync record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH8_CONTRACTS.f39, item });
  }
  const allItems = await deps.repositories.f39.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH8_CONTRACTS.f39,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF39Post(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch8Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f39DesktopAppInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f39-desktop-app", async () => {
    const result = await processDesktopVaultSync({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      encryptionSecret: deps.encryptionSecret,
      repository: deps.repositories.f39,
    });
    return { status: 201, body: { contract: BATCH8_CONTRACTS.f39, ...result } };
  });
}

export async function handleF40Get(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch8Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getPlatformIntegrationById(auth.principal.tenantId, id, deps.repositories.f40);
    if (!item) return errorJson("NOT_FOUND", "Platform integration record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH8_CONTRACTS.f40, item });
  }
  const allItems = await deps.repositories.f40.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH8_CONTRACTS.f40,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF40Post(request: Request, deps: Batch8HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch8Request(
    request,
    deps,
    ADMIN_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f40PlatformIntegrationInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  try {
    return await withIdempotency(request, auth.principal.tenantId, "f40-platform-integration", async () => {
      const result = await processPlatformIntegration({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: validation.data,
        signingSecret: deps.signingSecret,
        repository: deps.repositories.f40,
      });
      return { status: 201, body: { contract: BATCH8_CONTRACTS.f40, ...result } };
    });
  } catch (error) {
    if (error instanceof F40DomainError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}
