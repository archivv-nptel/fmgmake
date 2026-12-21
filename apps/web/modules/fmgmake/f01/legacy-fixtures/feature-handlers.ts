import {
  type FmgMakeRole,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "@/modules/api/v2/fmgmake-auth";
import { type Batch1HandlerDeps } from "./api-handlers";
import { ProbingConflictError } from "./f03-probing";
import {
  BranchingPatchSchema,
  BranchingRegisterSchema,
  MicroSurveyPatchSchema,
  MicroSurveyPostSchema,
  ProbingPatchSchema,
  ProbingPostSchema,
  RebacPatchSchema,
  RebacRelationSchema,
  RebacWriteSchema,
  SentimentIngestSchema,
  SentimentPatchSchema,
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

function errorJson(code: string, error: string, status: number, retryable = false): Response {
  return json(
    {
      ok: false,
      code,
      error,
      retryable,
      correlation_id: crypto.randomUUID(),
    },
    status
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

function pickResolver(request: Request, deps: Batch1HandlerDeps) {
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
  compute: () => Promise<CachedIdempotentResponse>
): Promise<Response> {
  const key = request.headers.get("idempotency-key")?.trim();
  if (!key) {
    const res = await compute();
    return json(res.body, res.status);
  }
  const cacheKey = `${tenantId}:${scope}:${key}`;
  const cached = idempotencyStore.get(cacheKey);
  if (cached) {
    return json(cached.body, cached.status, { "x-idempotency-replay": "true" });
  }
  const res = await compute();
  if (res.status >= 200 && res.status < 300) {
    idempotencyStore.set(cacheKey, res);
  }
  return json(res.body, res.status);
}

// ---------- R22-F01: ReBAC ----------

export async function handleRebacGet(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.rebac.getTupleById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "ReBAC tuple not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const objectId = url.searchParams.get("objectId")?.trim();
  if (objectId) {
    const relationParsed = RebacRelationSchema.safeParse(url.searchParams.get("relation") ?? "viewer");
    if (!relationParsed.success) {
      return errorJson("VALIDATION_ERROR", "Invalid relation parameter.", 400);
    }
    const allowed = await deps.services.rebac.checkPermission({
      tenantId: auth.principal.tenantId,
      objectType: url.searchParams.get("objectType") ?? "survey",
      objectId,
      subjectType: url.searchParams.get("subjectType") ?? "user",
      subjectId: url.searchParams.get("subjectId") ?? auth.principal.actorId,
      requiredRelation: relationParsed.data,
    });
    return json({ tenantId: auth.principal.tenantId, allowed });
  }

  const page = await deps.services.rebac.listTuples(auth.principal.tenantId, parsePagination(url));
  return json({ tenantId: auth.principal.tenantId, items: page.items, nextCursor: page.nextCursor });
}

export async function handleRebacPost(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = RebacWriteSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  return withIdempotency(request, auth.principal.tenantId, "rebac", async () => {
    const tuple = await deps.services.rebac.writeTuple({
      tenantId: auth.principal.tenantId,
      objectType: parsed.data.objectType,
      objectId: parsed.data.objectId,
      relation: parsed.data.relation,
      subjectType: parsed.data.subjectType,
      subjectId: parsed.data.subjectId,
    });
    return { status: 201, body: { tuple } };
  });
}

export async function handleRebacPatch(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = RebacPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const updated = await deps.services.rebac.updateTupleRelation(
    auth.principal.tenantId,
    parsed.data.id,
    parsed.data.relation
  );
  if (!updated) return errorJson("NOT_FOUND", "ReBAC tuple not found.", 404);
  return json({ tenantId: auth.principal.tenantId, tuple: updated });
}

export async function handleRebacDelete(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const revoked = await deps.services.rebac.deleteTupleById(auth.principal.tenantId, id);
    return json({ tenantId: auth.principal.tenantId, id, revoked });
  }

  const relationParsed = RebacRelationSchema.safeParse(url.searchParams.get("relation") ?? "viewer");
  if (!relationParsed.success) {
    return errorJson("VALIDATION_ERROR", "Invalid relation parameter.", 400);
  }

  const revoked = await deps.services.rebac.revokeTuple({
    tenantId: auth.principal.tenantId,
    objectType: url.searchParams.get("objectType") ?? "survey",
    objectId: url.searchParams.get("objectId") ?? "",
    relation: relationParsed.data,
    subjectType: url.searchParams.get("subjectType") ?? "user",
    subjectId: url.searchParams.get("subjectId") ?? "",
  });
  return json({ tenantId: auth.principal.tenantId, revoked });
}

// ---------- R22-F02: Micro-Surveys ----------

export async function handleMicroSurveysGet(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.microSurveys.getSurveyById(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Micro-survey not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const page = await deps.services.microSurveys.listSurveys(auth.principal.tenantId, parsePagination(url));
  return json({
    tenantId: auth.principal.tenantId,
    status: "ready",
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleMicroSurveysPost(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = MicroSurveyPostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (parsed.data.action === "create") {
    const data = parsed.data;
    return withIdempotency(request, auth.principal.tenantId, "micro-surveys-create", async () => {
      const survey = await deps.services.microSurveys.createSurvey({
        id: data.id,
        tenantId: auth.principal.tenantId,
        name: data.name,
        routePattern: data.routePattern,
        triggerType: data.triggerType,
        cooldownSec: data.cooldownSec,
        sampleRate: data.sampleRate,
        active: data.active,
      });
      return { status: 201, body: { tenantId: auth.principal.tenantId, survey } };
    });
  }

  const trigger = parsed.data;
  return withIdempotency(request, auth.principal.tenantId, "micro-surveys-eval", async () => {
    const result = await deps.services.microSurveys.evaluateTrigger({
      tenantId: auth.principal.tenantId,
      userId: trigger.userId,
      route: trigger.route,
      triggerType: trigger.triggerType,
      nowMs: trigger.nowMs ?? Date.now(),
    });
    return { status: 200, body: { tenantId: auth.principal.tenantId, ...result } };
  });
}

export async function handleMicroSurveysPatch(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = MicroSurveyPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const { id, tenantId: _ignored, ...patch } = parsed.data;
  const survey = await deps.services.microSurveys.updateSurvey(auth.principal.tenantId, id, patch);
  if (!survey) return errorJson("NOT_FOUND", "Micro-survey not found.", 404);
  return json({ tenantId: auth.principal.tenantId, survey });
}

export async function handleMicroSurveysDelete(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim() ?? "";
  if (!id) return errorJson("VALIDATION_ERROR", "id query parameter is required.", 400);
  const deleted = await deps.services.microSurveys.deleteSurvey(auth.principal.tenantId, id);
  return json({ tenantId: auth.principal.tenantId, id, deleted });
}

// ---------- R22-F03: AI Probing ----------

export async function handleProbingGet(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.probing.getSession(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Probing session not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const page = await deps.services.probing.listSessions(auth.principal.tenantId, parsePagination(url));
  return json({
    tenantId: auth.principal.tenantId,
    degraded: deps.services.probing.isTenantDegraded(auth.principal.tenantId),
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleProbingPost(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = ProbingPostSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (parsed.data.action === "create") {
    const data = parsed.data;
    return withIdempotency(request, auth.principal.tenantId, "probing-create", async () => {
      const session = await deps.services.probing.createSession({
        id: data.id,
        tenantId: auth.principal.tenantId,
        surveyId: data.surveyId,
        respondentId: data.respondentId,
      });
      return { status: 201, body: { session } };
    });
  }

  const turn = parsed.data;
  try {
    return await withIdempotency(request, auth.principal.tenantId, "probing-turn", async () => {
      const session = await deps.services.probing.submitTurn({
        tenantId: auth.principal.tenantId,
        sessionId: turn.sessionId,
        expectedVersion: turn.expectedVersion,
        answerText: turn.answerText,
        nowMs: turn.nowMs ?? Date.now(),
      });
      return { status: 200, body: { session } };
    });
  } catch (err) {
    if (err instanceof ProbingConflictError) {
      return errorJson("VERSION_CONFLICT", err.message, 409, true);
    }
    return errorJson("BAD_REQUEST", err instanceof Error ? err.message : "Failed.", 400);
  }
}

export async function handleProbingPatch(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = ProbingPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  if (typeof parsed.data.degraded === "boolean") {
    deps.services.probing.setTenantDegradedMode(auth.principal.tenantId, parsed.data.degraded);
  }
  if (parsed.data.status) {
    const session = await deps.services.probing.updateSessionStatus(
      auth.principal.tenantId,
      parsed.data.id,
      parsed.data.status
    );
    if (!session) return errorJson("NOT_FOUND", "Probing session not found.", 404);
    return json({
      tenantId: auth.principal.tenantId,
      degraded: deps.services.probing.isTenantDegraded(auth.principal.tenantId),
      session,
    });
  }
  return json({
    tenantId: auth.principal.tenantId,
    degraded: deps.services.probing.isTenantDegraded(auth.principal.tenantId),
  });
}

export async function handleProbingDelete(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim() ?? "";
  if (!id) return errorJson("VALIDATION_ERROR", "id query parameter is required.", 400);
  const deleted = await deps.services.probing.deleteSession(auth.principal.tenantId, id);
  return json({ tenantId: auth.principal.tenantId, id, deleted });
}

// ---------- R22-F04: Sentiment & Theme Clustering ----------

export async function handleSentimentGet(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.sentiment.getCluster(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Sentiment cluster not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const page = await deps.services.sentiment.listClustersPaginated(
    auth.principal.tenantId,
    parsePagination(url)
  );
  return json({
    tenantId: auth.principal.tenantId,
    clusters: page.items,
    items: page.items,
    nextCursor: page.nextCursor,
  });
}

export async function handleSentimentPost(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = SentimentIngestSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  return withIdempotency(request, auth.principal.tenantId, "sentiment", async () => {
    const result = await deps.services.sentiment.ingestAndRecompute({
      id: parsed.data.id ?? crypto.randomUUID(),
      tenantId: auth.principal.tenantId,
      themeKey: parsed.data.themeKey,
      score: parsed.data.score,
      responseText: parsed.data.responseText,
    });
    return { status: 201, body: { tenantId: auth.principal.tenantId, ...result } };
  });
}

export async function handleSentimentPatch(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = SentimentPatchSchema.safeParse(await readBody(request));
  if (!parsed.success) {
    return errorJson("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", 400);
  }
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId: parsed.data.tenantId,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const clusters = await deps.services.sentiment.renameCluster(
    auth.principal.tenantId,
    parsed.data.fromThemeKey,
    parsed.data.toThemeKey
  );
  return json({ tenantId: auth.principal.tenantId, clusters });
}

export async function handleSentimentDelete(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const themeKey = (url.searchParams.get("themeKey") ?? url.searchParams.get("id"))?.trim() ?? "";
  if (!themeKey) {
    return errorJson("VALIDATION_ERROR", "themeKey query parameter is required.", 400);
  }
  const deleted = await deps.services.sentiment.deleteClusterAndResponses(auth.principal.tenantId, themeKey);
  return json({ tenantId: auth.principal.tenantId, themeKey, deleted });
}

// ---------- R22-F05: Conditional Branching & Hidden Fields ----------

export async function handleBranchingGet(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const id = url.searchParams.get("id")?.trim();
  if (id) {
    const item = await deps.services.branching.getDag(auth.principal.tenantId, id);
    if (!item) return errorJson("NOT_FOUND", "Branching DAG not found.", 404);
    return json({ tenantId: auth.principal.tenantId, item });
  }

  const dagId = url.searchParams.get("dagId")?.trim() ?? "";
  const currentNode = url.searchParams.get("currentNode")?.trim() ?? "";
  if (dagId && currentNode) {
    const field = url.searchParams.get("field")?.trim() ?? "";
    const value = url.searchParams.get("value") ?? "";
    const numValue = Number(value);
    const answers: Record<string, string | number> = field
      ? { [field]: value !== "" && Number.isFinite(numValue) ? numValue : value }
      : {};
    const nextNode = await deps.services.branching.evaluateNextNode(
      auth.principal.tenantId,
      dagId,
      currentNode,
      answers
    );
    return json({ tenantId: auth.principal.tenantId, dagId, nextNode });
  }

  const page = await deps.services.branching.listDags(auth.principal.tenantId, parsePagination(url));
  return json({ tenantId: auth.principal.tenantId, items: page.items, nextCursor: page.nextCursor });
}

export async function handleBranchingPost(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = BranchingRegisterSchema.safeParse(await readBody(request));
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
    return await withIdempotency(request, auth.principal.tenantId, "branching", async () => {
      const dag = await deps.services.branching.registerDag({
        tenantId: auth.principal.tenantId,
        dagId: parsed.data.dagId,
        nodes: parsed.data.nodes,
        edges: parsed.data.edges,
      });
      const hiddenFieldSignature = parsed.data.hiddenFields
        ? await deps.services.branching.signHiddenFields(
            auth.principal.tenantId,
            parsed.data.dagId,
            parsed.data.hiddenFields
          )
        : undefined;
      return { status: 201, body: { dag, hiddenFieldSignature } };
    });
  } catch (err) {
    return errorJson("BAD_REQUEST", err instanceof Error ? err.message : "Failed.", 400);
  }
}

export async function handleBranchingPatch(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const parsed = BranchingPatchSchema.safeParse(await readBody(request));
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
    const dag = await deps.services.branching.updateDag({
      tenantId: auth.principal.tenantId,
      dagId: parsed.data.dagId,
      nodes: parsed.data.nodes,
      edges: parsed.data.edges,
    });
    return json({ tenantId: auth.principal.tenantId, dag });
  } catch (err) {
    return errorJson("BAD_REQUEST", err instanceof Error ? err.message : "Failed.", 400);
  }
}

export async function handleBranchingDelete(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    resolvePrincipal: pickResolver(request, deps),
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const dagId = (url.searchParams.get("dagId") ?? url.searchParams.get("id"))?.trim() ?? "";
  if (!dagId) return errorJson("VALIDATION_ERROR", "dagId query parameter is required.", 400);
  const deleted = await deps.services.branching.deleteDag(auth.principal.tenantId, dagId);
  return json({ tenantId: auth.principal.tenantId, dagId, deleted });
}
