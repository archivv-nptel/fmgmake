import { NextResponse } from "next/server";
import type { z } from "zod";
import {
  type AuthGuardResult,
  type FmgMakeRole,
  type VerifiedPrincipal,
  authenticateFmgMakeRequest,
} from "../../api/v2/fmgmake-auth";
import { evaluatePredictiveSurveyFatigue } from "./f76-fatigue-window";
import { evaluateMobileSdkRelease } from "./f77-mobile-sdk";
import { UnifiedXmPolicyError, dispatchUnifiedXmSpine } from "./f78-unified-xm-spine";
import { OpenWeightLicenseError, auditOpenWeightModelProfile } from "./f79-open-weight-models";
import { AutonomousGuardrailError, stageAutonomousNlRun } from "./f80-autonomous-nl-execution";
import type { Batch16Runtime } from "./runtime";
import {
  AutonomousNlRunCreateSchema,
  AutonomousNlRunUpdateSchema,
  Batch16DeleteSchema,
  FatigueWindowCreateSchema,
  FatigueWindowUpdateSchema,
  MobileSdkReleaseCreateSchema,
  MobileSdkReleaseUpdateSchema,
  OpenWeightModelCreateSchema,
  OpenWeightModelUpdateSchema,
  UnifiedXmSyncCreateSchema,
  UnifiedXmSyncUpdateSchema,
} from "./schemas";

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "analyst", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];

function jsonNoStore(body: unknown, status = 200, extraHeaders?: Record<string, string>): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...extraHeaders },
  });
}

function errorEnvelope(code: string, error: string, status: number, retryable = false): NextResponse {
  return jsonNoStore({ ok: false, code, error, retryable, correlation_id: crypto.randomUUID() }, status);
}

async function guardRequest(
  request: Request,
  runtime: Batch16Runtime,
  requiredRoles: readonly FmgMakeRole[]
): Promise<
  | { readonly ok: true; readonly principal: VerifiedPrincipal }
  | { readonly ok: false; readonly response: NextResponse }
> {
  const requestedOrg = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  const resolver =
    requestedOrg && runtime.resolvePrincipalForOrg
      ? runtime.resolvePrincipalForOrg(requestedOrg)
      : runtime.resolvePrincipal;

  const auth: AuthGuardResult = await authenticateFmgMakeRequest(request, {
    requiredRoles,
    resolvePrincipal: resolver,
  });
  if (!auth.ok) {
    return { ok: false, response: errorEnvelope(auth.code, auth.error, auth.status) };
  }
  return { ok: true, principal: auth.principal };
}

async function parseJsonBody<TSchema extends z.ZodTypeAny>(
  request: Request,
  schema: TSchema
): Promise<
  | { readonly ok: true; readonly data: z.infer<TSchema> }
  | { readonly ok: false; readonly response: NextResponse }
> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: errorEnvelope("INVALID_JSON", "Request body must be valid JSON.", 400) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: jsonNoStore(
        {
          ok: false,
          code: "VALIDATION_ERROR",
          error: "Payload failed schema validation.",
          retryable: false,
          correlation_id: crypto.randomUUID(),
          issues: parsed.error.issues,
        },
        400
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

function parsePagination(url: URL): { readonly limit: number; readonly cursor?: string } {
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "25", 10);
  const limit = Number.isNaN(rawLimit) ? 25 : Math.min(100, Math.max(1, rawLimit));
  const cursor = url.searchParams.get("cursor")?.trim() || undefined;
  return { limit, cursor };
}

export function createBatch16Handlers(getRuntime: () => Batch16Runtime) {
  const idempotencyCache = new Map<string, { readonly status: number; readonly body: unknown }>();

  const checkIdempotency = (tenantId: string, feature: string, request: Request) => {
    const key = request.headers.get("idempotency-key")?.trim();
    if (!key) return { cacheKey: null, cached: null };
    const cacheKey = `${tenantId}:${feature}:${key}`;
    return { cacheKey, cached: idempotencyCache.get(cacheKey) ?? null };
  };

  const storeIdempotency = (cacheKey: string | null, status: number, body: unknown) => {
    if (cacheKey) idempotencyCache.set(cacheKey, { status, body });
  };

  const handleGet = async <TRecord extends { readonly id: string }>(
    request: Request,
    feature: string,
    repoSelector: (runtime: Batch16Runtime) => {
      listByTenant: (
        tenantId: string,
        pagination?: { readonly limit?: number; readonly cursor?: string }
      ) => Promise<{ readonly items: readonly TRecord[]; readonly nextCursor: string | null }>;
      findByTenantAndId: (tenantId: string, id: string) => Promise<TRecord | null>;
    }
  ): Promise<NextResponse> => {
    const runtime = getRuntime();
    const auth = await guardRequest(request, runtime, READ_ROLES);
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const id = url.searchParams.get("id")?.trim();
    const repo = repoSelector(runtime);
    if (id) {
      const record = await repo.findByTenantAndId(auth.principal.tenantId, id);
      if (!record) return errorEnvelope("NOT_FOUND", "Record not found for tenant.", 404);
      return jsonNoStore({ ok: true, feature, record });
    }
    const page = await repo.listByTenant(auth.principal.tenantId, parsePagination(url));
    return jsonNoStore({ ok: true, feature, items: page.items, nextCursor: page.nextCursor });
  };

  const handleDelete = async (
    request: Request,
    deleteFn: (tenantId: string, id: string) => Promise<boolean>
  ): Promise<NextResponse> => {
    const runtime = getRuntime();
    const auth = await guardRequest(request, runtime, WRITE_ROLES);
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const queryId = url.searchParams.get("id")?.trim();
    const id =
      queryId ||
      (await parseJsonBody(request, Batch16DeleteSchema).then((res) => (res.ok ? res.data.id : "")));
    if (!id) return errorEnvelope("MISSING_ID", "Record id is required.", 400);

    const deleted = await deleteFn(auth.principal.tenantId, id);
    if (!deleted) return errorEnvelope("NOT_FOUND", "Record not found for tenant.", 404);
    return jsonNoStore({ ok: true, deletedId: id }, 200);
  };

  return {
    f76FatigueWindow: {
      GET: (request: Request) => handleGet(request, "R22-F76", (r) => r.repositories.fatigueWindow),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const idem = checkIdempotency(auth.principal.tenantId, "R22-F76", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }
        const parsed = await parseJsonBody(request, FatigueWindowCreateSchema);
        if (!parsed.ok) return parsed.response;

        const evaluated = await evaluatePredictiveSurveyFatigue({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          input: parsed.data,
        });
        const record = await runtime.repositories.fatigueWindow.upsert(
          auth.principal.tenantId,
          parsed.data.respondentKey,
          evaluated.recordData
        );
        const body = { ok: true, feature: "R22-F76", record, event: evaluated.event };
        storeIdempotency(idem.cacheKey, 201, body);
        return jsonNoStore(body, 201);
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, FatigueWindowUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const updated = await runtime.repositories.fatigueWindow.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          {
            optedOut: parsed.data.optedOut,
            eligibleToSend: !parsed.data.optedOut,
            decisionReason: parsed.data.optedOut ? "user_opted_out" : "eligible_within_optimal_window",
          }
        );
        if (!updated) return errorEnvelope("NOT_FOUND", "Fatigue record not found.", 404);
        return jsonNoStore({ ok: true, feature: "R22-F76", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.fatigueWindow.deleteByTenantAndId(tenantId, id)
        ),
    },

    f77MobileSdk: {
      GET: (request: Request) => handleGet(request, "R22-F77", (r) => r.repositories.mobileSdkRelease),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const idem = checkIdempotency(auth.principal.tenantId, "R22-F77", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }
        const parsed = await parseJsonBody(request, MobileSdkReleaseCreateSchema);
        if (!parsed.ok) return parsed.response;

        const evaluated = await evaluateMobileSdkRelease({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          signingKey: runtime.signingKey,
          input: parsed.data,
        });
        const record = await runtime.repositories.mobileSdkRelease.upsert(
          auth.principal.tenantId,
          parsed.data.releaseKey,
          evaluated.recordData
        );
        const body = {
          ok: true,
          feature: "R22-F77",
          record,
          sdkPackagePath: evaluated.sdkPackagePath,
          event: evaluated.event,
        };
        storeIdempotency(idem.cacheKey, 201, body);
        return jsonNoStore(body, 201);
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, MobileSdkReleaseUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const budgetPassed = parsed.data.bundleSizeKb <= 80 && parsed.data.crashFreeRate >= 99.95;
        const updated = await runtime.repositories.mobileSdkRelease.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          {
            bundleSizeKb: parsed.data.bundleSizeKb,
            crashFreeRate: parsed.data.crashFreeRate,
            budgetPassed,
            degraded: !budgetPassed,
          }
        );
        if (!updated) return errorEnvelope("NOT_FOUND", "SDK release record not found.", 404);
        return jsonNoStore({ ok: true, feature: "R22-F77", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.mobileSdkRelease.deleteByTenantAndId(tenantId, id)
        ),
    },

    f78UnifiedXm: {
      GET: (request: Request) => handleGet(request, "R22-F78", (r) => r.repositories.unifiedXmSync),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const idem = checkIdempotency(auth.principal.tenantId, "R22-F78", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }
        const parsed = await parseJsonBody(request, UnifiedXmSyncCreateSchema);
        if (!parsed.ok) return parsed.response;

        try {
          const dispatched = await dispatchUnifiedXmSpine({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            signingKey: runtime.signingKey,
            input: parsed.data,
          });
          const record = await runtime.repositories.unifiedXmSync.upsert(
            auth.principal.tenantId,
            parsed.data.syncKey,
            dispatched.recordData
          );
          const body = { ok: true, feature: "R22-F78", record, event: dispatched.event };
          storeIdempotency(idem.cacheKey, 201, body);
          return jsonNoStore(body, 201);
        } catch (err) {
          if (err instanceof UnifiedXmPolicyError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, UnifiedXmSyncUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const updated = await runtime.repositories.unifiedXmSync.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          {
            syncMode: parsed.data.partnerAvailable ? "live_cloudevents_spine" : "local_queue_l1_cache",
            degraded: !parsed.data.partnerAvailable,
          }
        );
        if (!updated) return errorEnvelope("NOT_FOUND", "XM sync record not found.", 404);
        return jsonNoStore({ ok: true, feature: "R22-F78", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.unifiedXmSync.deleteByTenantAndId(tenantId, id)
        ),
    },

    f79OpenWeightModel: {
      GET: (request: Request) => handleGet(request, "R22-F79", (r) => r.repositories.openWeightModel),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const idem = checkIdempotency(auth.principal.tenantId, "R22-F79", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }
        const parsed = await parseJsonBody(request, OpenWeightModelCreateSchema);
        if (!parsed.ok) return parsed.response;

        try {
          const audited = await auditOpenWeightModelProfile({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            input: parsed.data,
          });
          const record = await runtime.repositories.openWeightModel.upsert(
            auth.principal.tenantId,
            parsed.data.profileKey,
            audited.recordData
          );
          const body = {
            ok: true,
            feature: "R22-F79",
            record,
            role: audited.role,
            projectedMonthlyCostUsd: audited.projectedMonthlyCostUsd,
            event: audited.event,
          };
          storeIdempotency(idem.cacheKey, 201, body);
          return jsonNoStore(body, 201);
        } catch (err) {
          if (err instanceof OpenWeightLicenseError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, OpenWeightModelUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const existing = await runtime.repositories.openWeightModel.findByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id
        );
        if (!existing) return errorEnvelope("NOT_FOUND", "Model profile not found.", 404);

        const reaudited = await auditOpenWeightModelProfile({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          input: {
            profileKey: existing.profileKey,
            tier: parsed.data.tier,
            modelId: existing.modelId,
            monthlyResponses: 100_000,
          },
        });
        const updated = await runtime.repositories.openWeightModel.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          reaudited.recordData
        );
        return jsonNoStore({ ok: true, feature: "R22-F79", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.openWeightModel.deleteByTenantAndId(tenantId, id)
        ),
    },

    f80AutonomousNl: {
      GET: (request: Request) => handleGet(request, "R22-F80", (r) => r.repositories.autonomousNlRun),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const idem = checkIdempotency(auth.principal.tenantId, "R22-F80", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }
        const parsed = await parseJsonBody(request, AutonomousNlRunCreateSchema);
        if (!parsed.ok) return parsed.response;

        try {
          const staged = await stageAutonomousNlRun({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            signingKey: runtime.signingKey,
            input: parsed.data,
          });
          const record = await runtime.repositories.autonomousNlRun.upsert(
            auth.principal.tenantId,
            parsed.data.runKey,
            staged.recordData
          );
          const body = {
            ok: true,
            feature: "R22-F80",
            record,
            executionPlan: staged.executionPlan,
            event: staged.event,
          };
          storeIdempotency(idem.cacheKey, 201, body);
          return jsonNoStore(body, 201);
        } catch (err) {
          if (err instanceof AutonomousGuardrailError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, AutonomousNlRunUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const isApprove = parsed.data.action === "approve_hitl";
        const updated = await runtime.repositories.autonomousNlRun.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          {
            status: isApprove ? "executed" : "rolled_back",
            hitlApproved: isApprove,
            degraded: !isApprove,
          }
        );
        if (!updated) return errorEnvelope("NOT_FOUND", "Autonomous run not found.", 404);
        return jsonNoStore({ ok: true, feature: "R22-F80", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.autonomousNlRun.deleteByTenantAndId(tenantId, id)
        ),
    },
  };
}
