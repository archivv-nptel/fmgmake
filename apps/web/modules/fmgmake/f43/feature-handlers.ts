import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { F41DomainError, getNpsDriverRunById, processNpsDriverRegression } from "./f41-nps-regression";
import { F42DomainError, getPartialSubmissionById, processPartialSubmission } from "./f42-partial-submission";
import {
  getBehavioralTriggerById,
  listTenantPromptHistory,
  processBehavioralEventTrigger,
} from "./f43-behavioral-trigger";
import { getFairVolumeLedgerById, processFairVolumeMetering } from "./f44-fair-volume-meter";
import {
  getConversationalSessionById,
  listTenantRespondentSessions,
  processConversationalFormTurn,
} from "./f45-conversational-form";
import type { Batch9Repositories } from "./prisma-repositories";
import {
  BATCH9_CONTRACTS,
  f41NpsRegressionInputSchema,
  f42PartialSubmissionInputSchema,
  f43BehavioralTriggerInputSchema,
  f44FairVolumeMeterInputSchema,
  f45ConversationalFormInputSchema,
  listQuerySchema,
} from "./schemas";

export interface Batch9HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch9Repositories;
  readonly signingSecret: string;
  readonly encryptionSecret: string;
}

interface CachedIdempotentResponse {
  readonly status: number;
  readonly payload: unknown;
}

const MAX_IDEMPOTENCY_ENTRIES = 500;
const idempotencyCache = new Map<string, CachedIdempotentResponse>();

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "analyst", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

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

function errorEnvelope(code: string, message: string, status: number, issues?: unknown): Response {
  const body =
    issues !== undefined
      ? { ok: false, error: { code, message }, issues }
      : { ok: false, error: { code, message } };
  return jsonNoStore(body, status);
}

function parseListQuery(request: Request): {
  readonly limit: number;
  readonly cursor?: string;
  readonly id?: string;
} {
  const url = new URL(request.url);
  const parsed = listQuerySchema.safeParse({
    limit: url.searchParams.get("limit") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
    id: url.searchParams.get("id") ?? undefined,
  });
  if (!parsed.success) {
    return { limit: 25 };
  }
  return parsed.data;
}

function paginateByCursor<T extends { readonly id: string }>(
  rows: readonly T[],
  limit: number,
  cursor?: string
): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  let startIndex = 0;
  if (cursor) {
    const cursorIndex = rows.findIndex((row) => row.id === cursor);
    if (cursorIndex >= 0) {
      startIndex = cursorIndex + 1;
    }
  }
  const sliced = rows.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < rows.length;
  const lastItem = sliced.at(-1);
  return {
    items: sliced,
    nextCursor: hasMore && lastItem ? lastItem.id : null,
  };
}

function getIdempotencyCacheKey(request: Request, tenantId: string, routeSlug: string): string | null {
  const rawKey = request.headers.get("idempotency-key")?.trim();
  if (!rawKey) {
    return null;
  }
  return `${tenantId}|${routeSlug}|${rawKey}`;
}

function readIdempotentReplay(cacheKey: string | null): Response | null {
  if (!cacheKey) {
    return null;
  }
  const cached = idempotencyCache.get(cacheKey);
  if (!cached) {
    return null;
  }
  return jsonNoStore(cached.payload, cached.status, { "x-idempotency-replay": "true" });
}

function storeIdempotentResult(cacheKey: string | null, status: number, payload: unknown): void {
  if (!cacheKey) {
    return;
  }
  if (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
    const oldestKey = idempotencyCache.keys().next().value;
    if (oldestKey) {
      idempotencyCache.delete(oldestKey);
    }
  }
  idempotencyCache.set(cacheKey, { status, payload });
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
      response: errorEnvelope("INVALID_JSON", "Invalid JSON request body", 400),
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

async function authorizeBatch9Request(
  request: Request,
  deps: Batch9HandlerDeps,
  requiredRoles: readonly FmgMakeRole[],
  requestedTenantId?: string
) {
  // Explicitly close PR #85 x-actor-permissions spoofing: never honor untrusted permission/role headers.
  if (request.headers.has("x-actor-permissions") || request.headers.has("x-actor-roles")) {
    return {
      ok: false as const,
      response: errorEnvelope(
        "FORBIDDEN_HEADER",
        "Spoofable actor role/permission headers are forbidden",
        403
      ),
    };
  }
  const workspaceOrgId = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  const resolver = deps.resolvePrincipalForOrg
    ? deps.resolvePrincipalForOrg(workspaceOrgId)
    : deps.resolvePrincipal;

  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: resolver,
    requiredRoles,
    requestedTenantId,
  });
  if (!auth.ok) {
    return { ok: false as const, response: buildAuthErrorResponse(auth) };
  }
  if (auth.principal.roles.length === 0) {
    return {
      ok: false as const,
      response: errorEnvelope("FORBIDDEN_ROLE", "Actor has no assigned RBAC roles", 403),
    };
  }
  return { ok: true as const, principal: auth.principal };
}

export async function handleF41Get(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch9Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getNpsDriverRunById(auth.principal.tenantId, query.id, deps.repositories.f41);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `NPS driver run "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH9_CONTRACTS.f41,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f41.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH9_CONTRACTS.f41,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF41Post(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch9Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH9_CONTRACTS.f41.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f41NpsRegressionInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  try {
    const result = await processNpsDriverRegression({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      repository: deps.repositories.f41,
    });
    const payload = { contract: BATCH9_CONTRACTS.f41, ...result };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonNoStore(payload, 201);
  } catch (error) {
    if (error instanceof F41DomainError) {
      return errorEnvelope(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF42Get(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch9Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getPartialSubmissionById(auth.principal.tenantId, query.id, deps.repositories.f42);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Partial submission "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH9_CONTRACTS.f42,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f42.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH9_CONTRACTS.f42,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF42Post(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch9Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH9_CONTRACTS.f42.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f42PartialSubmissionInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  try {
    const result = await processPartialSubmission({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      signingSecret: deps.signingSecret,
      encryptionSecret: deps.encryptionSecret,
      repository: deps.repositories.f42,
    });
    const payload = { contract: BATCH9_CONTRACTS.f42, ...result };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonNoStore(payload, 201);
  } catch (error) {
    if (error instanceof F42DomainError) {
      return errorEnvelope(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF43Get(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch9Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getBehavioralTriggerById(auth.principal.tenantId, query.id, deps.repositories.f43);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Behavioral trigger "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH9_CONTRACTS.f43,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f43.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  const promptHistory = await listTenantPromptHistory(
    auth.principal.tenantId,
    query.limit,
    deps.repositories.f43
  );
  return jsonNoStore({
    contract: BATCH9_CONTRACTS.f43,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
    promptHistory,
  });
}

export async function handleF43Post(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch9Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH9_CONTRACTS.f43.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f43BehavioralTriggerInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processBehavioralEventTrigger({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    repository: deps.repositories.f43,
  });
  const payload = { contract: BATCH9_CONTRACTS.f43, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}

export async function handleF44Get(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch9Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getFairVolumeLedgerById(auth.principal.tenantId, query.id, deps.repositories.f44);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Fair volume ledger "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH9_CONTRACTS.f44,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f44.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH9_CONTRACTS.f44,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF44Post(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch9Request(
    request,
    deps,
    ADMIN_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH9_CONTRACTS.f44.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f44FairVolumeMeterInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processFairVolumeMetering({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    repository: deps.repositories.f44,
  });
  const payload = { contract: BATCH9_CONTRACTS.f44, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}

export async function handleF45Get(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch9Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getConversationalSessionById(
      auth.principal.tenantId,
      query.id,
      deps.repositories.f45
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Conversational session "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH9_CONTRACTS.f45,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const url = new URL(request.url);
  const respondentId = url.searchParams.get("respondentId") ?? undefined;
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await listTenantRespondentSessions(
    auth.principal.tenantId,
    fetchLimit,
    deps.repositories.f45,
    respondentId
  );
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH9_CONTRACTS.f45,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF45Post(request: Request, deps: Batch9HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch9Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH9_CONTRACTS.f45.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f45ConversationalFormInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processConversationalFormTurn({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    repository: deps.repositories.f45,
  });
  const payload = { contract: BATCH9_CONTRACTS.f45, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}
