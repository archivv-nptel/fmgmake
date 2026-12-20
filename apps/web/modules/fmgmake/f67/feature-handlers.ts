import {
  type FmgMakePermission,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
} from "../../api/v2/fmgmake-auth";
import { UnsafeExpressionError, evaluatePipingMath } from "./f66-piping-math";
import { MediaConsentRequiredError, evaluateMediaConsentClip } from "./f67-media-consent";
import { LegalFormLockError, evaluateLegalFormLock } from "./f68-legal-form-lock";
import { evaluateAgencySubOrg } from "./f69-agency-sub-org";
import { evaluateResponseQuota } from "./f70-response-quota";
import type { Batch14Repositories } from "./prisma-repositories";
import {
  AgencySubOrgCreateSchema,
  Batch14DeleteSchema,
  Batch14ListQuerySchema,
  LegalFormLockCreateSchema,
  MediaConsentCreateSchema,
  PipingMathCreateSchema,
  ResponseQuotaCreateSchema,
} from "./schemas";

export interface Batch14HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch14Repositories;
  readonly signingSecret: string;
  readonly encryptionSecret: string;
}

const MAX_IDEMPOTENCY_ENTRIES = 500;
const idempotencyCache = new Map<string, { readonly status: number; readonly body: string }>();

function storeIdempotencyEntry(key: string, status: number, body: string): void {
  if (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
    const oldestKey = idempotencyCache.keys().next().value;
    if (oldestKey !== undefined) {
      idempotencyCache.delete(oldestKey);
    }
  }
  idempotencyCache.set(key, { status, body });
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorResponse(code: string, message: string, status: number, issues?: unknown): Response {
  return jsonResponse(
    {
      ok: false,
      error: {
        code,
        message,
        ...(issues !== undefined ? { issues } : {}),
      },
    },
    status
  );
}

function readIdempotencyKey(request: Request, tenantId: string, feature: string): string | null {
  const raw = request.headers.get("idempotency-key")?.trim();
  if (!raw || raw.length > 160) {
    return null;
  }
  return `${tenantId}:${feature}:${raw}`;
}

function replayIfCached(cacheKey: string | null): Response | null {
  if (!cacheKey) return null;
  const cached = idempotencyCache.get(cacheKey);
  if (!cached) return null;
  return new Response(cached.body, {
    status: cached.status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "x-idempotency-replay": "true",
    },
  });
}

function createAndCacheJson(body: unknown, status: number, cacheKey: string | null): Response {
  const serialized = JSON.stringify(body);
  if (cacheKey && status >= 200 && status < 300) {
    storeIdempotencyEntry(cacheKey, status, serialized);
  }
  return new Response(serialized, {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function paginateItems<T extends { readonly id: string }>(
  allItems: readonly T[],
  limit: number,
  cursor?: string
): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  let startIndex = 0;
  if (cursor) {
    const idx = allItems.findIndex((item) => item.id === cursor);
    startIndex = idx >= 0 ? idx + 1 : allItems.length;
  }
  const slice = allItems.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < allItems.length;
  const nextCursor = hasMore && slice.length > 0 ? slice[slice.length - 1].id : null;
  return { items: slice, nextCursor };
}

function parseListQuery(request: Request) {
  const url = new URL(request.url);
  return Batch14ListQuerySchema.safeParse({
    id: url.searchParams.get("id") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
  });
}

async function requireAuth(
  request: Request,
  deps: Batch14HandlerDeps,
  requiredPermissions: readonly FmgMakePermission[]
) {
  const requestedOrgId = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  const resolver = deps.resolvePrincipalForOrg
    ? deps.resolvePrincipalForOrg(requestedOrgId)
    : deps.resolvePrincipal;

  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: resolver,
    requiredPermissions,
  });
  if (!auth.ok) {
    return {
      ok: false as const,
      response: errorResponse(auth.code, auth.message, auth.status),
    };
  }
  if (request.headers.get("x-actor-roles") || request.headers.get("x-actor-permissions")) {
    return {
      ok: false as const,
      response: errorResponse(
        "forbidden_spoofed_header",
        "Client-supplied role or permission override headers are prohibited",
        403
      ),
    };
  }
  if (requestedOrgId && auth.principal.tenantId !== requestedOrgId) {
    return {
      ok: false as const,
      response: errorResponse(
        "tenant_scope_mismatch",
        "Authenticated principal does not belong to requested workspace organization",
        403
      ),
    };
  }
  return { ok: true as const, principal: auth.principal };
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function handleGenericListOrGet<TRecord extends { readonly id: string }>(
  feature: string,
  request: Request,
  deps: Batch14HandlerDeps,
  repo: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<TRecord | null>;
    listByTenant: (tenantId: string) => Promise<TRecord[]>;
  }
): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (!query.success) {
    return errorResponse("validation_error", "Invalid query parameters", 400, query.error.issues);
  }

  if (query.data.id) {
    const record = await repo.findByTenantAndId(auth.principal.tenantId, query.data.id);
    if (!record) {
      return errorResponse("not_found", `Record '${query.data.id}' not found`, 404);
    }
    return jsonResponse({ ok: true, feature, tenantId: auth.principal.tenantId, record });
  }

  const allItems = await repo.listByTenant(auth.principal.tenantId);
  const page = paginateItems(allItems, query.data.limit, query.data.cursor);
  return jsonResponse({
    ok: true,
    feature,
    tenantId: auth.principal.tenantId,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

async function handleGenericDelete(
  feature: string,
  request: Request,
  deps: Batch14HandlerDeps,
  deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>
): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch14DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorResponse("validation_error", "Invalid delete payload", 400, parsed.error.issues);
  }

  const deleted = await deleteByTenantAndId(auth.principal.tenantId, parsed.data.id);
  if (!deleted) {
    return errorResponse("not_found", `Record '${parsed.data.id}' not found`, 404);
  }
  return jsonResponse({ ok: true, feature, deleted: true, id: parsed.data.id });
}

// ---------------- R22-F66: Dynamic Answer-Piping & Math Engine ----------------

export async function handleF66Get(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericListOrGet("R22-F66", request, deps, deps.repositories.pipingMath);
}

export async function handleF66Post(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = readIdempotencyKey(request, auth.principal.tenantId, "R22-F66");
  const replayed = replayIfCached(cacheKey);
  if (replayed) return replayed;

  const parsed = PipingMathCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorResponse("validation_error", "Invalid piping math payload", 400, parsed.error.issues);
  }

  try {
    const evalResult = await evaluatePipingMath(auth.principal.tenantId, parsed.data);
    const record = await deps.repositories.pipingMath.upsert(
      auth.principal.tenantId,
      parsed.data.formulaKey,
      {
        tenantId: auth.principal.tenantId,
        formulaKey: parsed.data.formulaKey,
        expression: parsed.data.expression,
        pipedTemplate: parsed.data.pipedTemplate,
        renderedText: evalResult.renderedText,
        numericResult: evalResult.numericResult,
        safeFallbackApplied: evalResult.safeFallbackApplied,
        guardReason: evalResult.guardReason,
        digestSha256: evalResult.digestSha256,
        degraded: evalResult.safeFallbackApplied,
        createdBy: auth.principal.actorId,
      }
    );
    return createAndCacheJson(
      { ok: true, feature: "R22-F66", record, cloudEvent: evalResult.cloudEvent },
      201,
      cacheKey
    );
  } catch (err) {
    if (err instanceof UnsafeExpressionError) {
      return errorResponse("unsafe_expression", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF66Delete(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericDelete("R22-F66", request, deps, deps.repositories.pipingMath.deleteByTenantAndId);
}

// ---------------- R22-F67: Audio/Video Consent-Gate & Transcript ----------------

export async function handleF67Get(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericListOrGet("R22-F67", request, deps, deps.repositories.mediaConsent);
}

export async function handleF67Post(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = readIdempotencyKey(request, auth.principal.tenantId, "R22-F67");
  const replayed = replayIfCached(cacheKey);
  if (replayed) return replayed;

  const parsed = MediaConsentCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorResponse("validation_error", "Invalid media consent payload", 400, parsed.error.issues);
  }

  try {
    const evalResult = await evaluateMediaConsentClip(
      auth.principal.tenantId,
      parsed.data,
      deps.encryptionSecret
    );
    const record = await deps.repositories.mediaConsent.upsert(auth.principal.tenantId, parsed.data.clipKey, {
      tenantId: auth.principal.tenantId,
      clipKey: parsed.data.clipKey,
      mediaType: parsed.data.mediaType,
      fileSizeBytes: parsed.data.fileSizeBytes,
      resolutionHeight: parsed.data.resolutionHeight ?? null,
      compressionProfile: evalResult.compressionProfile,
      compressedApplied: evalResult.compressedApplied,
      consentGranted: parsed.data.consentGranted,
      encryptedConsentCipher: evalResult.encryptedConsentCipher,
      encryptedConsentIv: evalResult.encryptedConsentIv,
      transcriptStatus: evalResult.transcriptStatus,
      r24SearchableDigest: evalResult.r24SearchableDigest,
      degraded: false,
      createdBy: auth.principal.actorId,
    });
    return createAndCacheJson(
      { ok: true, feature: "R22-F67", record, cloudEvent: evalResult.cloudEvent },
      201,
      cacheKey
    );
  } catch (err) {
    if (err instanceof MediaConsentRequiredError) {
      return errorResponse("consent_required", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF67Delete(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericDelete("R22-F67", request, deps, deps.repositories.mediaConsent.deleteByTenantAndId);
}

// ---------------- R22-F68: Multi-Step Approval & Legal Form Lock ----------------

export async function handleF68Get(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericListOrGet("R22-F68", request, deps, deps.repositories.legalFormLock);
}

export async function handleF68Post(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = readIdempotencyKey(request, auth.principal.tenantId, "R22-F68");
  const replayed = replayIfCached(cacheKey);
  if (replayed) return replayed;

  const parsed = LegalFormLockCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorResponse("validation_error", "Invalid legal form lock payload", 400, parsed.error.issues);
  }

  const existing = await deps.repositories.legalFormLock.findByTenantAndFormKey(
    auth.principal.tenantId,
    parsed.data.formKey
  );

  try {
    const evalResult = await evaluateLegalFormLock(
      auth.principal.tenantId,
      parsed.data,
      existing,
      auth.principal.roles,
      deps.signingSecret
    );
    const record = await deps.repositories.legalFormLock.upsert(
      auth.principal.tenantId,
      parsed.data.formKey,
      {
        tenantId: auth.principal.tenantId,
        formKey: parsed.data.formKey,
        versionNumber: evalResult.versionNumber,
        workflowState: evalResult.workflowState,
        hotfixFastTrackUsed: evalResult.hotfixFastTrackUsed,
        r38ComplianceLint: evalResult.r38ComplianceLint,
        immutableVersionSha256: evalResult.immutableVersionSha256,
        legalSignoffHmac: evalResult.legalSignoffHmac,
        schemaPayloadJson: parsed.data.schemaPayload,
        degraded: false,
        createdBy: auth.principal.actorId,
      }
    );
    return createAndCacheJson(
      { ok: true, feature: "R22-F68", record, cloudEvent: evalResult.cloudEvent },
      201,
      cacheKey
    );
  } catch (err) {
    if (err instanceof LegalFormLockError) {
      return errorResponse("form_legally_locked", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF68Delete(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericDelete("R22-F68", request, deps, deps.repositories.legalFormLock.deleteByTenantAndId);
}

// ---------------- R22-F69: White-Label Agency Sub-Org Console ----------------

export async function handleF69Get(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericListOrGet("R22-F69", request, deps, deps.repositories.agencySubOrg);
}

export async function handleF69Post(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = readIdempotencyKey(request, auth.principal.tenantId, "R22-F69");
  const replayed = replayIfCached(cacheKey);
  if (replayed) return replayed;

  const parsed = AgencySubOrgCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorResponse("validation_error", "Invalid agency sub-org payload", 400, parsed.error.issues);
  }

  const evalResult = await evaluateAgencySubOrg(auth.principal.tenantId, parsed.data, deps.signingSecret);
  const record = await deps.repositories.agencySubOrg.upsert(
    auth.principal.tenantId,
    parsed.data.subOrgSlug,
    {
      tenantId: auth.principal.tenantId,
      subOrgSlug: parsed.data.subOrgSlug,
      clientBrandName: parsed.data.clientBrandName,
      delegatedAdminEmail: parsed.data.delegatedAdminEmail,
      whiteLabelDomain: parsed.data.whiteLabelDomain,
      rlsPolicyKey: evalResult.rlsPolicyKey,
      switchTokenHmac: evalResult.switchTokenHmac,
      active: true,
      degraded: false,
      createdBy: auth.principal.actorId,
    }
  );
  return createAndCacheJson(
    { ok: true, feature: "R22-F69", record, cloudEvent: evalResult.cloudEvent },
    201,
    cacheKey
  );
}

export async function handleF69Delete(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericDelete("R22-F69", request, deps, deps.repositories.agencySubOrg.deleteByTenantAndId);
}

// ---------------- R22-F70: Live Response-Quota Waitlist & Redirect ----------------

export async function handleF70Get(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericListOrGet("R22-F70", request, deps, deps.repositories.responseQuota);
}

export async function handleF70Post(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = readIdempotencyKey(request, auth.principal.tenantId, "R22-F70");
  const replayed = replayIfCached(cacheKey);
  if (replayed) return replayed;

  const parsed = ResponseQuotaCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorResponse("validation_error", "Invalid response quota payload", 400, parsed.error.issues);
  }

  const existing = await deps.repositories.responseQuota.findByTenantAndKey(
    auth.principal.tenantId,
    parsed.data.quotaKey
  );
  const evalResult = await evaluateResponseQuota(auth.principal.tenantId, parsed.data, existing);
  const record = await deps.repositories.responseQuota.upsert(auth.principal.tenantId, parsed.data.quotaKey, {
    tenantId: auth.principal.tenantId,
    quotaKey: parsed.data.quotaKey,
    maxQuota: parsed.data.maxQuota,
    currentCount: evalResult.currentCount,
    waitlistCount: evalResult.waitlistCount,
    quotaReached: evalResult.quotaReached,
    redirectUrl: parsed.data.redirectUrl,
    lastActionStatus: evalResult.lastActionStatus,
    digestSha256: evalResult.digestSha256,
    degraded: evalResult.degraded,
    createdBy: auth.principal.actorId,
  });
  return createAndCacheJson(
    { ok: true, feature: "R22-F70", record, cloudEvent: evalResult.cloudEvent },
    201,
    cacheKey
  );
}

export async function handleF70Delete(request: Request, deps: Batch14HandlerDeps): Promise<Response> {
  return handleGenericDelete("R22-F70", request, deps, deps.repositories.responseQuota.deleteByTenantAndId);
}
