import {
  type FmgMakePermission,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
} from "../../api/v2/fmgmake-auth";
import { evaluateCustomDomainHub } from "./f56-custom-domain-hub";
import { evaluateAnomalySpike } from "./f57-anomaly-spike";
import { normalizeVocFeedback } from "./f58-voc-ingest";
import { MatrixDragValidationError, evaluateMatrixDragBlock } from "./f59-matrix-drag-rank";
import { PciScopeViolationError, evaluatePaymentDepositHandoff } from "./f60-payment-deposit";
import type { Batch12Repositories } from "./prisma-repositories";
import {
  AnomalySpikeCreateSchema,
  Batch12DeleteSchema,
  Batch12ListQuerySchema,
  CustomDomainHubCreateSchema,
  MatrixDragBlockCreateSchema,
  PaymentDepositCreateSchema,
  VocIngestCreateSchema,
} from "./schemas";

export interface Batch12HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch12Repositories;
  readonly signingSecret: string;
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
  const parsed = Batch12ListQuerySchema.safeParse({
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
  deps: Batch12HandlerDeps,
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

// ---------------- R22-F56: Multi-Brand Custom-Domain Form Hub ----------------

export async function handleF56Get(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.customDomainHub.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Custom domain hub "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F56", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.customDomainHub.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F56",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF56Post(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F56");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = CustomDomainHubCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const evalResult = await evaluateCustomDomainHub(auth.principal.tenantId, parsed.data, deps.signingSecret);
  const record = await deps.repositories.customDomainHub.upsert(
    auth.principal.tenantId,
    parsed.data.hostname,
    {
      tenantId: auth.principal.tenantId,
      hostname: parsed.data.hostname,
      brandName: parsed.data.brandName,
      hidePlatformBranding: parsed.data.hidePlatformBranding,
      cookieName: evalResult.cookieName,
      dnsVerified: evalResult.dnsVerified,
      txtVerificationToken: evalResult.txtVerificationToken,
      verificationGuide: evalResult.verificationGuide,
      tlsStatus: evalResult.tlsStatus,
      degraded: evalResult.degraded,
      createdBy: auth.principal.actorId,
    }
  );
  const payload = { feature: "R22-F56", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonResponse(payload, 201);
}

export async function handleF56Delete(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch12DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.customDomainHub.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Custom domain hub "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F56", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F57: Real-Time Anomaly & Sentiment Spike ----------------

export async function handleF57Get(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.anomalySpike.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Anomaly spike "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F57", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.anomalySpike.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F57",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF57Post(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F57");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = AnomalySpikeCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const evalResult = await evaluateAnomalySpike(auth.principal.tenantId, parsed.data);
  const record = await deps.repositories.anomalySpike.create({
    tenantId: auth.principal.tenantId,
    metricKey: parsed.data.metricKey,
    sampleCount: parsed.data.sampleCount,
    baselineMean: parsed.data.baselineMean,
    baselineStdDev: parsed.data.baselineStdDev,
    currentScore: parsed.data.currentScore,
    zScore: evalResult.zScore,
    zThreshold: parsed.data.zThreshold,
    lowVolumeSuppressed: evalResult.lowVolumeSuppressed,
    alertTriggered: evalResult.alertTriggered,
    severity: evalResult.severity,
    r38RootCauseBrief: evalResult.r38RootCauseBrief,
    digestSha256: evalResult.digestSha256,
    degraded: evalResult.degraded,
    createdBy: auth.principal.actorId,
  });
  const payload = { feature: "R22-F57", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonResponse(payload, 201);
}

export async function handleF57Delete(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch12DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.anomalySpike.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Anomaly spike "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F57", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F58: Omnichannel Unify-Feedback Ingest ----------------

export async function handleF58Get(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.vocIngest.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `VoC ingest record "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F58", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.vocIngest.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F58",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF58Post(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F58");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = VocIngestCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const evalResult = await normalizeVocFeedback(auth.principal.tenantId, parsed.data);
  const record = await deps.repositories.vocIngest.upsert(
    auth.principal.tenantId,
    parsed.data.sourceChannel,
    parsed.data.externalId,
    {
      tenantId: auth.principal.tenantId,
      sourceChannel: parsed.data.sourceChannel,
      externalId: parsed.data.externalId,
      normalizedScore100: evalResult.normalizedScore100,
      canonicalBody: evalResult.canonicalBody,
      authorHandle: evalResult.authorHandle,
      schemaDriftAdapted: evalResult.schemaDriftAdapted,
      sourceAttribution: evalResult.sourceAttribution,
      dedupeDigestSha256: evalResult.dedupeDigestSha256,
      r38R24EnvelopeJson: evalResult.r38R24Envelope,
      degraded: false,
      createdBy: auth.principal.actorId,
    }
  );
  const payload = { feature: "R22-F58", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonResponse(payload, 201);
}

export async function handleF58Delete(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch12DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.vocIngest.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `VoC ingest record "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F58", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F59: Interactive Matrix & Drag-Rank Blocks ----------------

export async function handleF59Get(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.matrixDragBlock.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Matrix block "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F59", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.matrixDragBlock.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F59",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF59Post(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F59");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = MatrixDragBlockCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  try {
    const evalResult = await evaluateMatrixDragBlock(auth.principal.tenantId, parsed.data);
    const record = await deps.repositories.matrixDragBlock.upsert(
      auth.principal.tenantId,
      parsed.data.blockKey,
      {
        tenantId: auth.principal.tenantId,
        blockKey: parsed.data.blockKey,
        blockType: parsed.data.blockType,
        viewportWidth: parsed.data.viewportWidth,
        renderMode: evalResult.renderMode,
        wcagLevel: evalResult.wcagLevel,
        ariaKeyboardReady: evalResult.ariaKeyboardReady,
        rankingsJson: parsed.data.submissions,
        aggregateJson: evalResult.aggregates,
        digestSha256: evalResult.digestSha256,
        degraded: false,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F59", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof MatrixDragValidationError) {
      return errorEnvelope("MATRIX_VALIDATION_FAILED", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF59Delete(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch12DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.matrixDragBlock.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Matrix block "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F59", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F60: Conditional Payment & Deposit Block ----------------

export async function handleF60Get(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.paymentDeposit.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Payment deposit handoff "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F60", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.paymentDeposit.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F60",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF60Post(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F60");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = PaymentDepositCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  try {
    const evalResult = await evaluatePaymentDepositHandoff(
      auth.principal.tenantId,
      parsed.data,
      deps.signingSecret
    );
    const record = await deps.repositories.paymentDeposit.upsert(
      auth.principal.tenantId,
      parsed.data.submissionKey,
      {
        tenantId: auth.principal.tenantId,
        submissionKey: parsed.data.submissionKey,
        currency: parsed.data.currency,
        amountCents: parsed.data.amountCents,
        depositPercent: parsed.data.depositPercent,
        chargeCents: evalResult.chargeCents,
        paymentStatus: evalResult.paymentStatus,
        r20SessionId: evalResult.r20SessionId,
        handoffSignatureHmac: evalResult.handoffSignatureHmac,
        partialSaveUrl: evalResult.partialSaveUrl,
        pciScopeZero: evalResult.pciScopeZero,
        degraded: evalResult.degraded,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F60", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof PciScopeViolationError) {
      return errorEnvelope("PCI_DATA_REJECTED", err.message, err.statusCode, {
        offendingKey: err.offendingKey,
      });
    }
    throw err;
  }
}

export async function handleF60Delete(request: Request, deps: Batch12HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch12DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.paymentDeposit.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Payment deposit handoff "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F60", deleted: true, id: parsed.data.id });
}
