import {
  type FmgMakeRole,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { type Batch2HandlerDeps } from "./auth-resolver";
import { buildAmpCorsHeaders } from "./f06-amp-polls";
import { BudgetExceededError } from "./f10-ai-router";
import {
  AiRouterPatchSchema,
  AiRouterPostSchema,
  AmpVotePatchSchema,
  AmpVotePostSchema,
  ConsentPatchSchema,
  ConsentPostSchema,
  RebacOutboxPatchSchema,
  RebacOutboxPostSchema,
  WebhookPatchSchema,
  WebhookPostSchema,
} from "./schemas";

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "analyst", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

interface CachedIdempotentResponse {
  readonly status: number;
  readonly body: unknown;
}

const idempotencyStore = new Map<string, CachedIdempotentResponse>();

function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorJson(
  code: string,
  error: string,
  status: number,
  retryable = false,
  extraHeaders?: Record<string, string>
): Response {
  return json(
    {
      ok: false,
      code,
      error,
      retryable,
      correlation_id: crypto.randomUUID(),
    },
    status,
    extraHeaders
  );
}

async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function parsePagination(url: URL): { limit?: number; cursor?: string } {
  const limitRaw = url.searchParams.get("limit");
  const cursor = url.searchParams.get("cursor")?.trim() || undefined;
  const parsed = limitRaw ? Number.parseInt(limitRaw, 10) : Number.NaN;
  return {
    limit: Number.isFinite(parsed) && parsed > 0 ? Math.min(100, parsed) : undefined,
    cursor,
  };
}

function pickResolver(request: Request, deps: Batch2HandlerDeps) {
  const orgHeader = request.headers.get("x-workspace-org-id")?.trim();
  if (orgHeader && deps.resolvePrincipalForOrg) {
    return deps.resolvePrincipalForOrg(orgHeader);
  }
  return deps.resolvePrincipal;
}

async function withIdempotency(
  request: Request,
  tenantId: string,
  scope: string,
  compute: () => Promise<CachedIdempotentResponse>,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  const key = request.headers.get("idempotency-key")?.trim();
  if (!key) {
    const res = await compute();
    return json(res.body, res.status, extraHeaders);
  }
  const cacheKey = `${tenantId}:${scope}:${key}`;
  const cached = idempotencyStore.get(cacheKey);
  if (cached) {
    return json(cached.body, cached.status, { ...extraHeaders, "x-idempotency-replay": "true" });
  }
  const res = await compute();
  if (res.status >= 200 && res.status < 300) {
    idempotencyStore.set(cacheKey, res);
  }
  return json(res.body, res.status, extraHeaders);
}

// ---------- R22-F06: AMP Polls ----------

export async function handleAmpPollsGet(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const ampHeaders = buildAmpCorsHeaders(url.searchParams.get("__amp_source_origin"));
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.ampPolls.getVoteById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "AMP vote not found.", 404, false, ampHeaders);
    return json({ tenantId: auth.principal.tenantId, item }, 200, ampHeaders);
  }

  const pollId = url.searchParams.get("pollId")?.trim() || undefined;
  const page = await deps.services.ampPolls.listVotes(auth.principal.tenantId, {
    ...parsePagination(url),
    pollId,
  });
  const tally = pollId ? await deps.services.ampPolls.getTally(auth.principal.tenantId, pollId) : undefined;
  return json(
    {
      tenantId: auth.principal.tenantId,
      pollId,
      tally,
      items: page.items,
      nextCursor: page.nextCursor,
    },
    200,
    ampHeaders
  );
}

export async function handleAmpPollsPost(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const ampHeaders = buildAmpCorsHeaders(url.searchParams.get("__amp_source_origin"));
  const parsed = AmpVotePostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid payload.",
      400,
      false,
      ampHeaders
    );
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  try {
    return await withIdempotency(
      request,
      auth.principal.tenantId,
      "amp-polls",
      async () => {
        const voteToken =
          parsed.data.voteToken ??
          (await deps.services.ampPolls.createVoteToken(
            auth.principal.tenantId,
            parsed.data.pollId,
            parsed.data.voterId
          ));
        const idempotencyKey =
          request.headers.get("idempotency-key")?.trim() ?? parsed.data.idempotencyKey ?? crypto.randomUUID();
        const result = await deps.services.ampPolls.submitVote({
          id: parsed.data.id ?? crypto.randomUUID(),
          tenantId: auth.principal.tenantId,
          pollId: parsed.data.pollId,
          optionId: parsed.data.optionId,
          voterId: parsed.data.voterId,
          voteToken,
          idempotencyKey,
        });
        return { status: result.deduplicated ? 200 : 201, body: result };
      },
      ampHeaders
    );
  } catch (err) {
    return errorJson("BAD_REQUEST", err instanceof Error ? err.message : "Failed.", 400, false, ampHeaders);
  }
}

export async function handleAmpPollsPatch(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = AmpVotePatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const vote = await deps.services.ampPolls.updateVoteOption(
    auth.principal.tenantId,
    parsed.data.id,
    parsed.data.optionId
  );
  if (!vote) return errorJson("NOT_FOUND", "AMP vote not found.", 404);
  return json({ tenantId: auth.principal.tenantId, vote });
}

export async function handleAmpPollsDelete(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim() ?? "";
  if (!id) return errorJson("VALIDATION_ERROR", "id query parameter is required.", 400);
  const deleted = await deps.services.ampPolls.deleteVote(auth.principal.tenantId, id);
  return json({ tenantId: auth.principal.tenantId, id, deleted });
}

// ---------- R22-F07: HIPAA/GDPR Consent Vault (Zero PII in URL) ----------

export async function handleConsentFormsGet(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  if (url.searchParams.has("subjectId") || url.searchParams.has("rawSubjectId")) {
    return errorJson(
      "PII_IN_QUERY_FORBIDDEN",
      "Raw subjectId is forbidden in GET query strings; pass pseudonymized subjectToken or record id.",
      400
    );
  }

  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.consentForms.getConsentById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Consent record not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const subjectToken = url.searchParams.get("subjectToken")?.trim() || undefined;
  const page = await deps.services.consentForms.listConsents(auth.principal.tenantId, {
    ...parsePagination(url),
    subjectToken,
  });
  return json({ tenantId: auth.principal.tenantId, items: page.items, nextCursor: page.nextCursor });
}

export async function handleConsentFormsPost(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = ConsentPostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  return withIdempotency(request, auth.principal.tenantId, "consent-forms", async () => {
    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ?? parsed.data.idempotencyKey ?? crypto.randomUUID();
    const result = await deps.services.consentForms.recordConsent({
      id: parsed.data.id ?? crypto.randomUUID(),
      tenantId: auth.principal.tenantId,
      rawSubjectId: parsed.data.rawSubjectId,
      policyVersion: parsed.data.policyVersion,
      status: parsed.data.status,
      metadata: parsed.data.metadata,
      idempotencyKey,
    });
    return { status: result.deduplicated ? 200 : 201, body: result };
  });
}

export async function handleConsentFormsPatch(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = ConsentPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const record = await deps.services.consentForms.updateConsentStatus(
    auth.principal.tenantId,
    parsed.data.id,
    parsed.data.status
  );
  if (!record) return errorJson("NOT_FOUND", "Consent record not found.", 404);
  return json({ tenantId: auth.principal.tenantId, record });
}

export async function handleConsentFormsDelete(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim() ?? "";
  if (!id) return errorJson("VALIDATION_ERROR", "id query parameter is required.", 400);
  const deleted = await deps.services.consentForms.deleteConsent(auth.principal.tenantId, id);
  return json({ tenantId: auth.principal.tenantId, id, deleted });
}

// ---------- R22-F08: Webhooks (SSRF Guard + Persistent Delivery Log) ----------

export async function handleWebhooksGet(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (url.searchParams.get("deliveries") === "true") {
    const endpointId = url.searchParams.get("endpointId")?.trim() || undefined;
    const deliveries = await deps.services.webhooks.listDeliveries(auth.principal.tenantId, endpointId);
    return json({ tenantId: auth.principal.tenantId, deliveries });
  }

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.webhooks.getPublicEndpointById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Webhook endpoint not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const page = await deps.services.webhooks.listPublicEndpointsPaginated(
    auth.principal.tenantId,
    parsePagination(url)
  );
  return json({
    tenantId: auth.principal.tenantId,
    endpoints: page.items,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleWebhooksPost(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = WebhookPostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  try {
    return await withIdempotency(request, auth.principal.tenantId, "webhooks", async () => {
      const endpoint = await deps.services.webhooks.registerEndpoint({
        id: parsed.data.id ?? crypto.randomUUID(),
        tenantId: auth.principal.tenantId,
        targetUrl: parsed.data.targetUrl,
        eventTypes: parsed.data.eventTypes,
        signingSecret: parsed.data.signingSecret,
        secretKeyId: parsed.data.secretKeyId,
      });
      return { status: 201, body: { endpoint } };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed.";
    const code = msg.startsWith("SSRF_BLOCKED") ? "SSRF_BLOCKED" : "BAD_REQUEST";
    return errorJson(code, msg, 400);
  }
}

export async function handleWebhooksPatch(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = WebhookPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  try {
    const { id, tenantId: _ignored, ...patch } = parsed.data;
    const endpoint = await deps.services.webhooks.updateEndpoint(auth.principal.tenantId, id, patch);
    if (!endpoint) return errorJson("NOT_FOUND", "Webhook endpoint not found.", 404);
    return json({ tenantId: auth.principal.tenantId, endpoint });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed.";
    const code = msg.startsWith("SSRF_BLOCKED") ? "SSRF_BLOCKED" : "BAD_REQUEST";
    return errorJson(code, msg, 400);
  }
}

export async function handleWebhooksDelete(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim() ?? "";
  if (!id) return errorJson("VALIDATION_ERROR", "id query parameter is required.", 400);
  const deleted = await deps.services.webhooks.deleteEndpoint(auth.principal.tenantId, id);
  return json({ tenantId: auth.principal.tenantId, id, deleted });
}

// ---------- R22-F09: ReBAC Isolation & Reliability Outbox ----------

export async function handleRebacIsolationGet(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.rebacIsolation.getEventById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Outbox event not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const page = await deps.services.rebacIsolation.listEvents(auth.principal.tenantId, parsePagination(url));
  return json({
    tenantId: auth.principal.tenantId,
    circuitOpen: deps.services.rebacIsolation.isCircuitOpen(auth.principal.tenantId, Date.now()),
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleRebacIsolationPost(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = RebacOutboxPostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const limit = deps.services.rebacIsolation.consumeRateLimit(auth.principal.tenantId, Date.now());
  if (!limit.allowed) {
    return errorJson("RATE_LIMITED", "Tenant rate limit exceeded.", 429, true);
  }

  return withIdempotency(request, auth.principal.tenantId, "rebac-isolation", async () => {
    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ?? parsed.data.idempotencyKey ?? crypto.randomUUID();
    const result = await deps.services.rebacIsolation.enqueueOutbox({
      id: parsed.data.id ?? crypto.randomUUID(),
      tenantId: auth.principal.tenantId,
      eventType: parsed.data.eventType,
      payload: parsed.data.payload,
      idempotencyKey,
    });
    return { status: result.deduplicated ? 200 : 201, body: { ...result, remainingQuota: limit.remaining } };
  });
}

export async function handleRebacIsolationPatch(
  request: Request,
  deps: Batch2HandlerDeps
): Promise<Response> {
  const parsed = RebacOutboxPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (parsed.data.resetCircuit) {
    deps.services.rebacIsolation.resetCircuit(auth.principal.tenantId);
  }
  if (parsed.data.id && parsed.data.status) {
    const event = await deps.services.rebacIsolation.updateEventStatus(
      auth.principal.tenantId,
      parsed.data.id,
      parsed.data.status
    );
    if (!event) return errorJson("NOT_FOUND", "Outbox event not found.", 404);
    return json({ tenantId: auth.principal.tenantId, event });
  }
  return json({
    tenantId: auth.principal.tenantId,
    circuitOpen: deps.services.rebacIsolation.isCircuitOpen(auth.principal.tenantId, Date.now()),
  });
}

export async function handleRebacIsolationDelete(
  request: Request,
  deps: Batch2HandlerDeps
): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim() ?? "";
  if (!id) return errorJson("VALIDATION_ERROR", "id query parameter is required.", 400);
  const deleted = await deps.services.rebacIsolation.deleteEvent(auth.principal.tenantId, id);
  return json({ tenantId: auth.principal.tenantId, id, deleted });
}

// ---------- R22-F10: R38 Unified AI Router & DLP ----------

export async function handleAiRouterGet(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.aiRouter.getTraceById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "AI routing trace not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const [budget, page] = await Promise.all([
    deps.services.aiRouter.getBudgetStatus(auth.principal.tenantId),
    deps.services.aiRouter.listTraces(auth.principal.tenantId, parsePagination(url)),
  ]);
  return json({
    tenantId: auth.principal.tenantId,
    budget,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleAiRouterPost(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = AiRouterPostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  try {
    return await withIdempotency(request, auth.principal.tenantId, "ai-router", async () => {
      const result = await deps.services.aiRouter.routePrompt({
        traceId: parsed.data.traceId ?? crypto.randomUUID(),
        tenantId: auth.principal.tenantId,
        prompt: parsed.data.prompt,
        estimatedTokens: parsed.data.estimatedTokens,
        priority: parsed.data.priority,
      });
      return { status: 201, body: result };
    });
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      return errorJson("BUDGET_EXCEEDED", err.message, 429, false);
    }
    return errorJson("BAD_REQUEST", err instanceof Error ? err.message : "Failed.", 400);
  }
}

export async function handleAiRouterPatch(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const parsed = AiRouterPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const budget = await deps.services.aiRouter.updateBudgetLimit(
    auth.principal.tenantId,
    parsed.data.monthlyLimit
  );
  return json({ tenantId: auth.principal.tenantId, budget });
}

export async function handleAiRouterDelete(request: Request, deps: Batch2HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const traceId = (url.searchParams.get("traceId") ?? url.searchParams.get("id"))?.trim() ?? "";
  if (!traceId) {
    return errorJson("VALIDATION_ERROR", "traceId query parameter is required.", 400);
  }
  const deleted = await deps.services.aiRouter.deleteTrace(auth.principal.tenantId, traceId);
  return json({ tenantId: auth.principal.tenantId, traceId, deleted });
}
