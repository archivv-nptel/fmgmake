import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { getEsignEnvelopeById, processEsignEnvelope } from "./f46-esign-envelope";
import { F47DomainError, getOcrPrefillJobById, processOcrDocumentPrefill } from "./f47-ocr-prefill";
import { getB2bHealthRollupById, processB2bHealthRollup } from "./f48-b2b-health";
import { getExPulseRollupById, processExPulseRollup } from "./f49-ex-pulse";
import { getMaxDiffStudyById, processMaxDiffStudy } from "./f50-maxdiff-study";
import type { Batch10Repositories } from "./prisma-repositories";
import {
  BATCH10_CONTRACTS,
  f46EsignInputSchema,
  f47OcrPrefillInputSchema,
  f48B2bHealthInputSchema,
  f49ExPulseInputSchema,
  f50MaxDiffInputSchema,
  listQuerySchema,
} from "./schemas";

export interface Batch10HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch10Repositories;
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

async function authorizeBatch10Request(
  request: Request,
  deps: Batch10HandlerDeps,
  requiredRoles: readonly FmgMakeRole[],
  requestedTenantId?: string
) {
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

export async function handleF46Get(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch10Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getEsignEnvelopeById(auth.principal.tenantId, query.id, deps.repositories.f46);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `E-sign envelope "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH10_CONTRACTS.f46,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f46.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH10_CONTRACTS.f46,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF46Post(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch10Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH10_CONTRACTS.f46.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f46EsignInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processEsignEnvelope({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    signingSecret: deps.signingSecret,
    repository: deps.repositories.f46,
  });
  const payload = { contract: BATCH10_CONTRACTS.f46, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}

export async function handleF47Get(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch10Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getOcrPrefillJobById(auth.principal.tenantId, query.id, deps.repositories.f47);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `OCR prefill job "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH10_CONTRACTS.f47,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f47.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH10_CONTRACTS.f47,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF47Post(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch10Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH10_CONTRACTS.f47.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f47OcrPrefillInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  try {
    const result = await processOcrDocumentPrefill({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      repository: deps.repositories.f47,
    });
    const payload = { contract: BATCH10_CONTRACTS.f47, ...result };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonNoStore(payload, 201);
  } catch (error) {
    if (error instanceof F47DomainError) {
      return errorEnvelope(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF48Get(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch10Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getB2bHealthRollupById(auth.principal.tenantId, query.id, deps.repositories.f48);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `B2B health rollup "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH10_CONTRACTS.f48,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f48.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH10_CONTRACTS.f48,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF48Post(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch10Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH10_CONTRACTS.f48.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f48B2bHealthInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processB2bHealthRollup({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    repository: deps.repositories.f48,
  });
  const payload = { contract: BATCH10_CONTRACTS.f48, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}

export async function handleF49Get(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch10Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getExPulseRollupById(auth.principal.tenantId, query.id, deps.repositories.f49);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `EX pulse rollup "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH10_CONTRACTS.f49,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f49.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH10_CONTRACTS.f49,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF49Post(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch10Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH10_CONTRACTS.f49.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f49ExPulseInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processExPulseRollup({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    encryptionSecret: deps.encryptionSecret,
    repository: deps.repositories.f49,
  });
  const payload = { contract: BATCH10_CONTRACTS.f49, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}

export async function handleF50Get(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const auth = await authorizeBatch10Request(request, deps, READ_ROLES);
  if (!auth.ok) {
    return auth.response;
  }
  const query = parseListQuery(request);
  if (query.id) {
    const record = await getMaxDiffStudyById(auth.principal.tenantId, query.id, deps.repositories.f50);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `MaxDiff study "${query.id}" not found`, 404);
    }
    return jsonNoStore({
      contract: BATCH10_CONTRACTS.f50,
      tenantId: auth.principal.tenantId,
      record,
    });
  }
  const fetchLimit = Math.min(100, query.limit + 50);
  const rows = await deps.repositories.f50.listByTenant(auth.principal.tenantId, fetchLimit);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonNoStore({
    contract: BATCH10_CONTRACTS.f50,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF50Post(request: Request, deps: Batch10HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }
  const auth = await authorizeBatch10Request(
    request,
    deps,
    WRITE_ROLES,
    readRequestedTenantId(parsedBody.data)
  );
  if (!auth.ok) {
    return auth.response;
  }
  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, BATCH10_CONTRACTS.f50.routeSlug);
  const replay = readIdempotentReplay(cacheKey);
  if (replay) {
    return replay;
  }
  const validation = f50MaxDiffInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, validation.error.issues);
  }
  const result = await processMaxDiffStudy({
    tenantId: auth.principal.tenantId,
    actorId: auth.principal.actorId,
    input: validation.data,
    repository: deps.repositories.f50,
  });
  const payload = { contract: BATCH10_CONTRACTS.f50, ...result };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonNoStore(payload, 201);
}
