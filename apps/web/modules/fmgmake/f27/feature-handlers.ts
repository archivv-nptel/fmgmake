import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { F26DomainError, getCommsDeliveryById, processEmailEdgeOperation } from "./f26-email-edge";
import { F27DomainError, getAuditEntryById, processSsoScimAuditSync } from "./f27-sso-scim-audit";
import { getGraphSyncEntityById, processLightRagEnrichment } from "./f28-lightrag-graph";
import { getAudioMediaSessionById, processVoiceTtsSession } from "./f29-voice-tts";
import { F30DomainError, getOcrExtractionJobById, processNeuralOcrIngestion } from "./f30-neural-ocr";
import type { Batch6Repositories } from "./prisma-repositories";
import {
  BATCH6_CONTRACTS,
  f26EmailEdgeInputSchema,
  f27SsoScimInputSchema,
  f28LightRagInputSchema,
  f29VoiceTtsInputSchema,
  f30OcrInputSchema,
  listQuerySchema,
} from "./schemas";

export interface Batch6HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch6Repositories;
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

function pickResolver(request: Request, deps: Batch6HandlerDeps): PrincipalResolver {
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

export async function handleF26Get(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: READ_ROLES,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getCommsDeliveryById(auth.principal.tenantId, id, deps.repositories.f26);
    if (!item) return errorJson("NOT_FOUND", "Email delivery record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH6_CONTRACTS.f26, item });
  }
  const allItems = await deps.repositories.f26.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH6_CONTRACTS.f26,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF26Post(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: WRITE_ROLES,
    requestedTenantId: readRequestedTenantId(parsedBody.data),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const validation = f26EmailEdgeInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  try {
    return await withIdempotency(request, auth.principal.tenantId, "f26-email-edge", async () => {
      const result = await processEmailEdgeOperation({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: validation.data,
        signingSecret: deps.signingSecret,
        encryptionSecret: deps.encryptionSecret,
        repository: deps.repositories.f26,
      });
      return { status: 201, body: { contract: BATCH6_CONTRACTS.f26, ...result } };
    });
  } catch (error) {
    if (error instanceof F26DomainError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF27Get(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: READ_ROLES,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getAuditEntryById(auth.principal.tenantId, id, deps.repositories.f27);
    if (!item) return errorJson("NOT_FOUND", "SSO/SCIM audit record not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH6_CONTRACTS.f27, item });
  }
  const allItems = await deps.repositories.f27.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH6_CONTRACTS.f27,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF27Post(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: readRequestedTenantId(parsedBody.data),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const validation = f27SsoScimInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  try {
    return await withIdempotency(request, auth.principal.tenantId, "f27-sso-scim", async () => {
      const result = await processSsoScimAuditSync({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: validation.data,
        signingSecret: deps.signingSecret,
        repository: deps.repositories.f27,
      });
      return { status: 201, body: { contract: BATCH6_CONTRACTS.f27, ...result } };
    });
  } catch (error) {
    if (error instanceof F27DomainError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}

export async function handleF28Get(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: READ_ROLES,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getGraphSyncEntityById(auth.principal.tenantId, id, deps.repositories.f28);
    if (!item) return errorJson("NOT_FOUND", "LightRAG graph entity not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH6_CONTRACTS.f28, item });
  }
  const allItems = await deps.repositories.f28.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH6_CONTRACTS.f28,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF28Post(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: WRITE_ROLES,
    requestedTenantId: readRequestedTenantId(parsedBody.data),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const validation = f28LightRagInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f28-lightrag", async () => {
    const result = await processLightRagEnrichment({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      repository: deps.repositories.f28,
    });
    return { status: 201, body: { contract: BATCH6_CONTRACTS.f28, ...result } };
  });
}

export async function handleF29Get(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: READ_ROLES,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getAudioMediaSessionById(auth.principal.tenantId, id, deps.repositories.f29);
    if (!item) return errorJson("NOT_FOUND", "Audio media session not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH6_CONTRACTS.f29, item });
  }
  const allItems = await deps.repositories.f29.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH6_CONTRACTS.f29,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF29Post(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: WRITE_ROLES,
    requestedTenantId: readRequestedTenantId(parsedBody.data),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const validation = f29VoiceTtsInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  return withIdempotency(request, auth.principal.tenantId, "f29-voice-tts", async () => {
    const result = await processVoiceTtsSession({
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      input: validation.data,
      repository: deps.repositories.f29,
    });
    return { status: 201, body: { contract: BATCH6_CONTRACTS.f29, ...result } };
  });
}

export async function handleF30Get(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: READ_ROLES,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await getOcrExtractionJobById(auth.principal.tenantId, id, deps.repositories.f30);
    if (!item) return errorJson("NOT_FOUND", "OCR extraction job not found.", 404);
    return jsonNoStore({ ok: true, contract: BATCH6_CONTRACTS.f30, item });
  }
  const allItems = await deps.repositories.f30.listByTenant(
    auth.principal.tenantId,
    Math.max(parseListLimit(request), 100)
  );
  const page = paginateItems(allItems, url);
  return jsonNoStore({
    contract: BATCH6_CONTRACTS.f30,
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleF30Post(request: Request, deps: Batch6HandlerDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) return parsedBody.response;
  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: pickResolver(request, deps),
    requiredRoles: WRITE_ROLES,
    requestedTenantId: readRequestedTenantId(parsedBody.data),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);
  const validation = f30OcrInputSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return errorJson("VALIDATION_ERROR", validation.error.issues[0]?.message ?? "Validation failed", 400);
  }
  try {
    return await withIdempotency(request, auth.principal.tenantId, "f30-neural-ocr", async () => {
      const result = await processNeuralOcrIngestion({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: validation.data,
        repository: deps.repositories.f30,
      });
      return { status: 201, body: { contract: BATCH6_CONTRACTS.f30, ...result } };
    });
  } catch (error) {
    if (error instanceof F30DomainError) {
      return errorJson(error.code, error.message, error.statusCode);
    }
    throw error;
  }
}
