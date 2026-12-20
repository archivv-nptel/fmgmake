import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { getSovereignBundleById, processSovereignBundleReconciliation } from "./f31-sovereign-bundle";
import { F32DomainError, getPluginExtensionById, processSandboxedPluginHook } from "./f32-plugin-runtime";
import { F33DomainError, getI18nOverrideBundleById, processI18nCompliancePack } from "./f33-i18n-pack";
import { getMobileSyncCursorById, processPwaOfflineSync } from "./f34-pwa-sync";
import { getAutonomousAgentRunById, processAutonomousAgentRun } from "./f35-autonomous-agent";
import type { Batch7Repositories } from "./prisma-repositories";
import {
  BATCH7_CONTRACTS,
  f31SovereignBundleInputSchema,
  f32PluginRuntimeInputSchema,
  f33I18nPackInputSchema,
  f34PwaSyncInputSchema,
  f35AgentRunInputSchema,
  listQuerySchema,
} from "./schemas";

export interface Batch7HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch7Repositories;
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

function pickResolver(request: Request, deps: Batch7HandlerDeps): PrincipalResolver {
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

async function authorizeBatch7Request(
  request: Request,
  deps: Batch7HandlerDeps,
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
  // Explicitly close PR #76 empty-roles RBAC bypass: principals with zero roles are always denied.
  if (auth.principal.roles.length === 0) {
    return {
      ok: false as const,
      response: errorJson("FORBIDDEN_ROLE", "Actor has no assigned RBAC roles", 403),
    };
  }
  return { ok: true as const, principal: auth.principal };
}

export async function handleF31Get(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch7Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getSovereignBundleById(auth.principal.tenantId, id, deps.repositories.f31);
    if (!item) return errorJson("NOT_FOUND", "Sovereign deployment release not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH7_CONTRACTS.f31, item });
  }
  const allItems = await deps.repositories.f31.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH7_CONTRACTS.f31,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF31Post(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch7Request(
    request,
    deps,
    ADMIN_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f31SovereignBundleInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f31-sovereign-bundle", async () => {
    const result = await processSovereignBundleReconciliation({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      signingSecret: deps.signingSecret,
      repository: deps.repositories.f31,
    });
    return { status: 201, body: { contract: BATCH7_CONTRACTS.f31, ...result } };
  });
}

export async function handleF32Get(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch7Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getPluginExtensionById(auth.principal.tenantId, id, deps.repositories.f32);
    if (!item) return errorJson("NOT_FOUND", "Installed plugin extension not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH7_CONTRACTS.f32, item });
  }
  const allItems = await deps.repositories.f32.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH7_CONTRACTS.f32,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF32Post(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch7Request(
    request,
    deps,
    ADMIN_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f32PluginRuntimeInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  try {
    return await withIdempotency(request, auth.principal.tenantId, "f32-plugin-runtime", async () => {
      const result = await processSandboxedPluginHook({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: validation.data,
        signingSecret: deps.signingSecret,
        repository: deps.repositories.f32,
      });
      return { status: 201, body: { contract: BATCH7_CONTRACTS.f32, ...result } };
    });
  } catch (error) {
    if (error instanceof F32DomainError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF33Get(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch7Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getI18nOverrideBundleById(auth.principal.tenantId, id, deps.repositories.f33);
    if (!item) return errorJson("NOT_FOUND", "i18n override bundle not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH7_CONTRACTS.f33, item });
  }
  const allItems = await deps.repositories.f33.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH7_CONTRACTS.f33,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF33Post(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch7Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f33I18nPackInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  try {
    return await withIdempotency(request, auth.principal.tenantId, "f33-i18n-pack", async () => {
      const result = await processI18nCompliancePack({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: validation.data,
        repository: deps.repositories.f33,
      });
      return { status: 201, body: { contract: BATCH7_CONTRACTS.f33, ...result } };
    });
  } catch (error) {
    if (error instanceof F33DomainError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF34Get(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch7Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getMobileSyncCursorById(auth.principal.tenantId, id, deps.repositories.f34);
    if (!item) return errorJson("NOT_FOUND", "Mobile sync cursor not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH7_CONTRACTS.f34, item });
  }
  const allItems = await deps.repositories.f34.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH7_CONTRACTS.f34,
    tenantId: auth.principal.tenantId,
    serviceWorkerUrl: "/fmgmake-sw.js",
    manifestUrl: "/fmgmake-manifest.webmanifest",
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF34Post(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch7Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f34PwaSyncInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f34-pwa-sync", async () => {
    const result = await processPwaOfflineSync({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      encryptionSecret: deps.encryptionSecret,
      repository: deps.repositories.f34,
    });
    return { status: 201, body: { contract: BATCH7_CONTRACTS.f34, ...result } };
  });
}

export async function handleF35Get(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch7Request(request, deps, READ_ROLES);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getAutonomousAgentRunById(auth.principal.tenantId, id, deps.repositories.f35);
    if (!item) return errorJson("NOT_FOUND", "Autonomous agent run not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH7_CONTRACTS.f35, item });
  }
  const allItems = await deps.repositories.f35.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH7_CONTRACTS.f35,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF35Post(request: Request, deps: Batch7HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authorizeBatch7Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) return auth.response;
  const validation = f35AgentRunInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f35-autonomous-agent", async () => {
    const result = await processAutonomousAgentRun({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      repository: deps.repositories.f35,
    });
    return { status: 201, body: { contract: BATCH7_CONTRACTS.f35, ...result } };
  });
}
