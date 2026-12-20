import {
  type FmgMakePermission,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
} from "../../api/v2/fmgmake-auth";
import { FtcReviewPolicyError, evaluateReviewNudge } from "./f61-review-nudge";
import { HipaaBaaRequiredError, evaluateLongitudinalDiff } from "./f62-longitudinal-diff";
import { evaluateExperimentStratified } from "./f63-experiment-stratified";
import { RESURVEY_COOLDOWN_DAYS, evaluateClosedLoopSla } from "./f64-closed-loop-sla";
import { BreakingMigrationRequiredError, evaluateSurveyGitopsSpec } from "./f65-survey-gitops";
import type { Batch13Repositories } from "./prisma-repositories";
import {
  Batch13DeleteSchema,
  Batch13ListQuerySchema,
  ClosedLoopSlaCreateSchema,
  ExperimentStratifiedCreateSchema,
  LongitudinalDiffCreateSchema,
  ReviewNudgeCreateSchema,
  SurveyGitopsCreateSchema,
} from "./schemas";

export interface Batch13HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly repositories: Batch13Repositories;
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
  const parsed = Batch13ListQuerySchema.safeParse({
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
  deps: Batch13HandlerDeps,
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

// ---------------- R22-F61: Survey-Triggered In-App Review Nudge ----------------

export async function handleF61Get(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.reviewNudge.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Review nudge "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F61", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.reviewNudge.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F61",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF61Post(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F61");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = ReviewNudgeCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  try {
    const evalResult = await evaluateReviewNudge(auth.principal.tenantId, parsed.data, deps.signingSecret);
    const record = await deps.repositories.reviewNudge.upsert(
      auth.principal.tenantId,
      parsed.data.campaignKey,
      {
        tenantId: auth.principal.tenantId,
        campaignKey: parsed.data.campaignKey,
        targetPlatform: parsed.data.targetPlatform,
        deepLinkUrl: evalResult.deepLinkUrl,
        promptCopy: parsed.data.promptCopy,
        ftcNonGatedCompliant: evalResult.ftcNonGatedCompliant,
        neutralWordingPassed: evalResult.neutralWordingPassed,
        trackingSigHmac: evalResult.trackingSigHmac,
        degraded: false,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F61", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof FtcReviewPolicyError) {
      return errorEnvelope("FTC_POLICY_VIOLATION", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF61Delete(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch13DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.reviewNudge.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Review nudge "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F61", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F62: Longitudinal Patient/Client Cohort Diff ----------------

export async function handleF62Get(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.longitudinalDiff.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Longitudinal cohort diff "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F62", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.longitudinalDiff.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F62",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF62Post(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F62");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = LongitudinalDiffCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  try {
    const evalResult = await evaluateLongitudinalDiff(
      auth.principal.tenantId,
      parsed.data,
      deps.encryptionSecret
    );
    const record = await deps.repositories.longitudinalDiff.upsert(
      auth.principal.tenantId,
      parsed.data.patientKey,
      parsed.data.instrument,
      {
        tenantId: auth.principal.tenantId,
        patientKey: parsed.data.patientKey,
        instrument: parsed.data.instrument,
        baselineScore: parsed.data.baselineScore,
        day30Score: evalResult.day30Score,
        day90Score: evalResult.day90Score,
        day30Delta: evalResult.day30Delta,
        day90Delta: evalResult.day90Delta,
        dropoutDetected: evalResult.dropoutDetected,
        r25ReminderScheduled: evalResult.r25ReminderScheduled,
        encryptedNotesCipher: evalResult.encryptedNotesCipher,
        encryptedNotesIv: evalResult.encryptedNotesIv,
        hipaaBaaEnforced: true,
        digestSha256: evalResult.digestSha256,
        degraded: evalResult.dropoutDetected,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F62", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof HipaaBaaRequiredError) {
      return errorEnvelope("HIPAA_BAA_REQUIRED", err.message, err.statusCode);
    }
    throw err;
  }
}

export async function handleF62Delete(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch13DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.longitudinalDiff.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Longitudinal cohort diff "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F62", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F63: R16 Experiment-Stratified Sampling ----------------

export async function handleF63Get(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.experimentStratified.findByTenantAndId(
      auth.principal.tenantId,
      query.id
    );
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Experiment sampling "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F63", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.experimentStratified.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F63",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF63Post(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F63");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = ExperimentStratifiedCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const evalResult = await evaluateExperimentStratified(auth.principal.tenantId, parsed.data);
  const record = await deps.repositories.experimentStratified.upsert(
    auth.principal.tenantId,
    parsed.data.experimentKey,
    {
      tenantId: auth.principal.tenantId,
      experimentKey: parsed.data.experimentKey,
      samplingMode: evalResult.samplingMode,
      targetQuotaPerArm: parsed.data.targetQuotaPerArm,
      armCountsJson: evalResult.armCounts,
      maxSkewPercent: evalResult.maxSkewPercent,
      withinSkewBudget: evalResult.withinSkewBudget,
      allocationHash: evalResult.allocationHash,
      degraded: evalResult.degraded,
      createdBy: auth.principal.actorId,
    }
  );
  const payload = { feature: "R22-F63", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, 201, payload);
  return jsonResponse(payload, 201);
}

export async function handleF63Delete(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch13DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.experimentStratified.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Experiment sampling "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F63", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F64: Automated Closed-Loop Ticket SLA ----------------

export async function handleF64Get(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.closedLoopSla.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Closed-loop SLA "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F64", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.closedLoopSla.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F64",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF64Post(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F64");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = ClosedLoopSlaCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const now = parsed.data.nowIso ? new Date(parsed.data.nowIso) : new Date();
  const cutoff = new Date(now.getTime() - RESURVEY_COOLDOWN_DAYS * 24 * 60 * 60 * 1000);
  const recentResurvey = await deps.repositories.closedLoopSla.findRecentResurveyByRespondent(
    auth.principal.tenantId,
    parsed.data.respondentId,
    cutoff
  );

  const evalResult = await evaluateClosedLoopSla(
    auth.principal.tenantId,
    parsed.data,
    Boolean(recentResurvey)
  );
  const record = await deps.repositories.closedLoopSla.create({
    tenantId: auth.principal.tenantId,
    respondentId: parsed.data.respondentId,
    r21TicketId: parsed.data.r21TicketId,
    assigneeId: parsed.data.assigneeId,
    ticketStatus: parsed.data.ticketStatus,
    slaHours: parsed.data.slaHours,
    resurveyAllowed: evalResult.resurveyAllowed,
    loopSpamBlocked: evalResult.loopSpamBlocked,
    r38DraftReply: evalResult.r38DraftReply,
    auditDigestSha256: evalResult.auditDigestSha256,
    degraded: evalResult.degraded,
    createdBy: auth.principal.actorId,
  });

  const status = evalResult.loopSpamBlocked ? 409 : 201;
  const payload = { feature: "R22-F64", record, cloudEvent: evalResult.cloudEvent };
  storeIdempotentResult(cacheKey, status, payload);
  return jsonResponse(payload, status);
}

export async function handleF64Delete(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch13DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.closedLoopSla.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Closed-loop SLA "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F64", deleted: true, id: parsed.data.id });
}

// ---------------- R22-F65: Declarative Survey-as-Code GitOps CLI ----------------

export async function handleF65Get(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:read"]);
  if (!auth.ok) return auth.response;

  const query = parseListQuery(request);
  if (query.id) {
    const record = await deps.repositories.surveyGitops.findByTenantAndId(auth.principal.tenantId, query.id);
    if (!record) {
      return errorEnvelope("NOT_FOUND", `Survey GitOps spec "${query.id}" not found`, 404);
    }
    return jsonResponse({ feature: "R22-F65", tenantId: auth.principal.tenantId, record });
  }

  const rows = await deps.repositories.surveyGitops.listByTenant(auth.principal.tenantId);
  const page = paginateByCursor(rows, query.limit, query.cursor);
  return jsonResponse({
    feature: "R22-F65",
    tenantId: auth.principal.tenantId,
    count: page.items.length,
    nextCursor: page.nextCursor,
    items: page.items,
  });
}

export async function handleF65Post(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const cacheKey = getIdempotencyCacheKey(request, auth.principal.tenantId, "R22-F65");
  const replay = readIdempotentReplay(cacheKey);
  if (replay) return replay;

  const parsed = SurveyGitopsCreateSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  try {
    const evalResult = await evaluateSurveyGitopsSpec(auth.principal.tenantId, parsed.data);
    const record = await deps.repositories.surveyGitops.upsert(
      auth.principal.tenantId,
      parsed.data.surveySlug,
      parsed.data.schemaVersion,
      {
        tenantId: auth.principal.tenantId,
        surveySlug: parsed.data.surveySlug,
        schemaVersion: parsed.data.schemaVersion,
        migrationVersion: parsed.data.migrationVersion ?? null,
        breakingChangeDetected: evalResult.breakingChangeDetected,
        diffSummaryJson: evalResult.diffSummary,
        canonicalSchemaJson: parsed.data.nextQuestions,
        gitAuditSha256: evalResult.gitAuditSha256,
        degraded: false,
        createdBy: auth.principal.actorId,
      }
    );
    const payload = { feature: "R22-F65", record, cloudEvent: evalResult.cloudEvent };
    storeIdempotentResult(cacheKey, 201, payload);
    return jsonResponse(payload, 201);
  } catch (err) {
    if (err instanceof BreakingMigrationRequiredError) {
      return errorEnvelope("BREAKING_MIGRATION_REQUIRED", err.message, err.statusCode, {
        breakingReasons: err.breakingReasons,
      });
    }
    throw err;
  }
}

export async function handleF65Delete(request: Request, deps: Batch13HandlerDeps): Promise<Response> {
  const auth = await requireAuth(request, deps, ["fmgmake:write"]);
  if (!auth.ok) return auth.response;

  const parsed = Batch13DeleteSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    return errorEnvelope("VALIDATION_ERROR", "Validation failed", 400, { issues: parsed.error.issues });
  }

  const deleted = await deps.repositories.surveyGitops.deleteByTenantAndId(
    auth.principal.tenantId,
    parsed.data.id
  );
  if (!deleted) {
    return errorEnvelope("NOT_FOUND", `Survey GitOps spec "${parsed.data.id}" not found`, 404);
  }
  return jsonResponse({ feature: "R22-F65", deleted: true, id: parsed.data.id });
}
