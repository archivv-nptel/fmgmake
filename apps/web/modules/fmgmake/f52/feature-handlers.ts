import {
  type FmgMakePermission,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
} from "../../api/v2/fmgmake-auth";
import { VanWestendorpValidationError, evaluateVanWestendorpLab } from "./f51-van-westendorp";
import { evaluatePmfCohort } from "./f52-pmf-tracker";
import { ProgressiveProfilingError, evaluateProgressiveProfile } from "./f53-progressive-profiling";
import { SAVE_OFFER_COOLDOWN_DAYS, evaluateChurnSaveOffer } from "./f54-churn-save-router";
import { scrubVerbatimPii } from "./f55-pii-scrubber";
import type { Batch11Repositories } from "./prisma-repositories";
import {
  Batch11DeleteSchema,
  Batch11ListQuerySchema,
  ChurnSaveOfferCreateSchema,
  PiiScrubCreateSchema,
  PmfCohortCreateSchema,
  ProgressiveProfileUpsertSchema,
  VanWestendorpCreateSchema,
} from "./schemas";

export interface Batch11HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch11Repositories;
  readonly signingSecret: string;
  readonly encryptionSecret: string;
}

interface CachedIdempotentResponse {
  readonly status: number;
  readonly payload: unknown;
}

const MAX_IDEMPOTENCY_ENTRIES = 500;
const idempotencyCache = new Map<string, CachedIdempotentResponse>();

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

function errorEnvelope(
  code: string,
  message: string,
  status: number,
  extra?: Record<string, unknown>
): Response {
  return jsonResponse({ ok: false, error: { code, message }, ...extra }, status);
}

function parseListQuery(request: Request): {
  readonly limit: number;
  readonly cursor?: string;
  readonly id?: string;
} {
  const url = new URL(request.url);
  const parsed = Batch11ListQuerySchema.safeParse({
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

function getIdempotencyCacheKey(request: Request, tenantId: string, feature: string): string | null {
  const rawKey = request.headers.get("idempotency-key")?.trim();
  if (!rawKey) {
    return null;
  }
  return `${tenantId}|${feature}|${rawKey}`;
}

function readIdempotentReplay(cacheKey: string | null): Response | null {
  if (!cacheKey) {
    return null;
  }
  const cached = idempotencyCache.get(cacheKey);
  if (!cached) {
    return null;
  }
  return jsonResponse(cached.payload, cached.status, { "x-idempotency-replay": "true" });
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

async function requireAuth(
  request: Request,
  deps: Batch11HandlerDeps,
  requiredPermissions: readonly FmgMakePermission[]
) {
  const workspaceOrgId = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  const resolver = deps.resolvePrincipalForOrg
    ? deps.resolvePrincipalForOrg(workspaceOrgId)
    : deps.resolvePrincipal;

  const auth = await authenticateFmgMakeRequest(request, {
    resolvePrincipal: resolver,
    requiredPermissions,
  });
  if (!auth.ok) {
    return {
      ok: false as const,
      response: errorEnvelope(auth.code, auth.message, auth.status),
    };
  }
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
  return { ok: true as const, principal: auth.principal };
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

// ---------------- R22-F51: Van Westendorp Price-Sensitivity Lab ----------------

export async function handleF51Get(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.vanWestendorp.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Van Westendorp study "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F51", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.vanWestendorp.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F51",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF51Post(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F51");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = VanWestendorpCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  try {
    const evalResult = await evaluateVanWestendorpLab(auth.principal.tenantId, parsed.data);
    const record = await deps.repositories.vanWestendorp.upsert(
      auth.principal.tenantId,
      parsed.data.studyKey,
      {
        tenantId: auth.principal.tenantId,
        studyKey: parsed.data.studyKey,
        currency: parsed.data.currency,
        sampleSize: evalResult.sampleSize,
        opp: evalResult.opp,
        idp: evalResult.idp,
        pmc: evalResult.pmc,
        pme: evalResult.pme,
        optimalBandMin: evalResult.optimalBandMin,
        optimalBandMax: evalResult.optimalBandMax,
        r38Summary: evalResult.r38Summary,
        responsesJson: parsed.data.responses,
        digestSha256: evalResult.digestSha256,
        degraded: false,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F51", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof VanWestendorpValidationError) {
      return errorEnvelope("MONOTONIC_CHECK_FAILED", err.message, err.statusCode, {
        respondentId: err.respondentId,
      });
    }
    throw err;
  }
}

export async function handleF51Delete(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch11DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.vanWestendorp.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Van Westendorp study "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F51", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F52: Continuous PMF (Sean Ellis) Tracker ----------------

export async function handleF52Get(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.pmfCohort.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `PMF cohort "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F52", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.pmfCohort.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F52",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF52Post(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F52");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = PmfCohortCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const evalResult = await evaluatePmfCohort(auth.principal.tenantId, parsed.data);
  const record = await deps.repositories.pmfCohort.upsert(auth.principal.tenantId, parsed.data.cohortKey, {
    tenantId: auth.principal.tenantId,
    cohortKey: parsed.data.cohortKey,
    productArea: parsed.data.productArea,
    sampleSize: evalResult.sampleSize,
    veryDisappointed: evalResult.veryDisappointed,
    somewhatDisappointed: evalResult.somewhatDisappointed,
    notDisappointed: evalResult.notDisappointed,
    noLongerUse: evalResult.noLongerUse,
    pmfPercent: evalResult.pmfPercent,
    meetsBenchmark: evalResult.meetsBenchmark,
    samplingSeedHash: evalResult.samplingSeedHash,
    r38SegmentInsight: evalResult.r38SegmentInsight,
    degraded: false,
    createdBy: auth.principal.actorId,
  });
  const payload = { feature: "R22-F52", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonResponse(payload, 201);
}

export async function handleF52Delete(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch11DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.pmfCohort.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `PMF cohort "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F52", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F53: Zero-Party Data Progressive Profiling ----------------

export async function handleF53Get(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.progressiveProfile.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Progressive profile "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F53", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.progressiveProfile.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F53",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF53Post(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F53");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = ProgressiveProfileUpsertSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const existing = await deps.repositories.progressiveProfile.findByTenantAndUser(
    auth.principal.tenantId,
    parsed.data.userId
  );
  const existingAnswered = Array.isArray(existing?.answeredQuestionIds)
    ? (existing.answeredQuestionIds as string[])
    : [];
  const existingTraits =
    existing?.traitsJson && typeof existing.traitsJson === "object"
      ? (existing.traitsJson as Record<
          string,
          { value: string; consentVersion: string; consentPurpose: string }
        >)
      : {};

  try {
    const evalResult = await evaluateProgressiveProfile(
      auth.principal.tenantId,
      parsed.data,
      existingAnswered,
      existingTraits
    );
    const record = await deps.repositories.progressiveProfile.upsert(
      auth.principal.tenantId,
      parsed.data.userId,
      {
        tenantId: auth.principal.tenantId,
        userId: parsed.data.userId,
        sessionId: parsed.data.sessionId,
        answeredQuestionIds: evalResult.answeredQuestionIds,
        traitsJson: evalResult.traits,
        nextQuestionId: evalResult.nextQuestionId,
        profileFillPercent: evalResult.profileFillPercent,
        consentGranted: parsed.data.consentGranted,
        consentVersion: parsed.data.consentVersion,
        consentPurpose: parsed.data.consentPurpose,
        r26SyncDigest: evalResult.r26SyncDigest,
        degraded: false,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F53", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof ProgressiveProfilingError) {
      return errorEnvelope("PROGRESSIVE_PROFILING_REJECTED", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF53Delete(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch11DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.progressiveProfile.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Progressive profile "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F53", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F54: Churn-Cancel Flow & Save-Offer Router ----------------

export async function handleF54Get(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.churnSaveOffer.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Churn save offer "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F54", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.churnSaveOffer.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F54",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF54Post(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F54");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = ChurnSaveOfferCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const now = parsed.data.nowIso ? new Date(parsed.data.nowIso) : new Date();
  const cutoff = new Date(now.getTime() - SAVE_OFFER_COOLDOWN_DAYS * 24 * 60 * 60 * 1000);
  const recentOffer = await deps.repositories.churnSaveOffer.findRecentEligibleBySubscription(
    auth.principal.tenantId,
    parsed.data.subscriptionId,
    cutoff
  );

  const evalResult = await evaluateChurnSaveOffer(
    auth.principal.tenantId,
    parsed.data,
    Boolean(recentOffer),
    deps.signingSecret
  );

  const record = await deps.repositories.churnSaveOffer.create({
    tenantId: auth.principal.tenantId,
    subscriptionId: parsed.data.subscriptionId,
    cancelReason: parsed.data.cancelReason,
    offerCode: evalResult.offerCode,
    offerEligible: evalResult.offerEligible,
    abuseGuardTriggered: evalResult.abuseGuardTriggered,
    accepted: evalResult.accepted,
    r20ActionStatus: evalResult.r20ActionStatus,
    auditSealHmac: evalResult.auditSealHmac,
    r38ReasonSummary: evalResult.r38ReasonSummary,
    degraded: evalResult.abuseGuardTriggered,
    createdBy: auth.principal.actorId,
  });

  const status = evalResult.abuseGuardTriggered ? 409 : 201;
  const payload = { feature: "R22-F54", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, status, payload);
  return jsonResponse(payload, status);
}

export async function handleF54Delete(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch11DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.churnSaveOffer.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Churn save offer "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F54", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F55: Verbatim PII Auto-Scrub Before AI/BI ----------------

export async function handleF55Get(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.piiScrub.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `PII scrub record "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F55", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.piiScrub.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F55",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF55Post(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F55");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = PiiScrubCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const evalResult = await scrubVerbatimPii(auth.principal.tenantId, parsed.data, deps.encryptionSecret);
  const record = await deps.repositories.piiScrub.upsert(auth.principal.tenantId, parsed.data.responseKey, {
    tenantId: auth.principal.tenantId,
    responseKey: parsed.data.responseKey,
    scrubbedText: evalResult.scrubbedText,
    redactionCount: evalResult.redactionCount,
    redactedTypesJson: evalResult.redactedTypes,
    encryptedVaultCipher: evalResult.encryptedVaultCipher,
    encryptedVaultIv: evalResult.encryptedVaultIv,
    scrubDigestSha256: evalResult.scrubDigestSha256,
    reversibleEnabled: parsed.data.reversibleEnabled,
    degraded: false,
    createdBy: auth.principal.actorId,
  });

  const payload = {
    feature: "R22-F55",
    record,
    detokenizedPreview: evalResult.detokenizedPreview,
    cloudEvent: evalResult.cloudEvent,
  };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonResponse(payload, 201);
}

export async function handleF55Delete(request: Request, deps: Batch11HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch11DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.piiScrub.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `PII scrub record "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F55", deleted: true, id: parsed.data.id });
}
