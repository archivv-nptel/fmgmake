import { NextResponse } from "next/server";
import type { z } from "zod";
import {
  type AuthGuardResult,
  type FmgMakeRole,
  type VerifiedPrincipal,
  authenticateFmgMakeRequest,
} from "../../api/v2/fmgmake-auth";
import { evaluateTranslationQaBackCheck } from "./f71-translation-qa";
import { TrustBoardGateError, buildBrandedTrustBoard } from "./f72-trust-board";
import { ingestQrSpikeBatch } from "./f73-qr-spike-buffer";
import { AirGapPolicyError, provisionAirGapBundle } from "./f74-air-gap-bundle";
import { executeDsarErasureSweep } from "./f75-dsar-erasure";
import type { Batch15Runtime } from "./runtime";
import {
  AirGapBundleCreateSchema,
  AirGapBundleUpdateSchema,
  Batch15DeleteSchema,
  DsarErasureCreateSchema,
  DsarErasureUpdateSchema,
  QrSpikeBufferCreateSchema,
  QrSpikeBufferUpdateSchema,
  TranslationQaCreateSchema,
  TranslationQaUpdateSchema,
  TrustBoardCreateSchema,
  TrustBoardUpdateSchema,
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
  return jsonNoStore(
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

async function guardRequest(
  request: Request,
  runtime: Batch15Runtime,
  requiredRoles: readonly FmgMakeRole[]
): Promise<
  | { readonly ok: true; readonly principal: VerifiedPrincipal }
  | { readonly ok: false; readonly response: NextResponse }
> {
  const requestedWorkspaceOrg = request.headers.get("x-workspace-org-id")?.trim() || undefined;
  const resolver =
    requestedWorkspaceOrg && runtime.resolvePrincipalForOrg
      ? runtime.resolvePrincipalForOrg(requestedWorkspaceOrg)
      : runtime.resolvePrincipal;

  const auth: AuthGuardResult = await authenticateFmgMakeRequest(request, {
    requiredRoles,
    resolvePrincipal: resolver,
  });
  if (!auth.ok) {
    return {
      ok: false,
      response: errorEnvelope(auth.code, auth.error, auth.status, false),
    };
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
    return {
      ok: false,
      response: errorEnvelope("INVALID_JSON", "Request body must be valid JSON.", 400),
    };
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

export function createBatch15Handlers(getRuntime: () => Batch15Runtime) {
  const idempotencyCache = new Map<string, { readonly status: number; readonly body: unknown }>();

  const checkIdempotency = (tenantId: string, feature: string, request: Request) => {
    const key = request.headers.get("idempotency-key")?.trim();
    if (!key) return { cacheKey: null, cached: null };
    const cacheKey = `${tenantId}:${feature}:${key}`;
    return { cacheKey, cached: idempotencyCache.get(cacheKey) ?? null };
  };

  const storeIdempotency = (cacheKey: string | null, status: number, body: unknown) => {
    if (cacheKey) {
      idempotencyCache.set(cacheKey, { status, body });
    }
  };

  const handleGet = async <TRecord extends { readonly id: string }>(
    request: Request,
    feature: string,
    repoSelector: (runtime: Batch15Runtime) => {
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
      (await parseJsonBody(request, Batch15DeleteSchema).then((res) => (res.ok ? res.data.id : "")));
    if (!id) {
      return errorEnvelope("MISSING_ID", "Record id is required.", 400);
    }

    const deleted = await deleteFn(auth.principal.tenantId, id);
    if (!deleted) {
      return errorEnvelope("NOT_FOUND", "Record not found for tenant.", 404);
    }
    return jsonNoStore({ ok: true, deletedId: id }, 200);
  };

  return {
    f71TranslationQa: {
      GET: (request: Request) => handleGet(request, "R22-F71", (r) => r.repositories.translationQa),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;

        const idem = checkIdempotency(auth.principal.tenantId, "R22-F71", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }

        const parsed = await parseJsonBody(request, TranslationQaCreateSchema);
        if (!parsed.ok) return parsed.response;

        const evaluated = await evaluateTranslationQaBackCheck({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          input: parsed.data,
        });
        const record = await runtime.repositories.translationQa.upsert(
          auth.principal.tenantId,
          parsed.data.surveyLocaleKey,
          evaluated.recordData
        );
        const body = {
          ok: true,
          feature: "R22-F71",
          record,
          missingGlossaryTerms: evaluated.missingGlossaryTerms,
          event: evaluated.event,
        };
        storeIdempotency(idem.cacheKey, 201, body);
        return jsonNoStore(body, 201);
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, TranslationQaUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const existing = await runtime.repositories.translationQa.findByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id
        );
        if (!existing) return errorEnvelope("NOT_FOUND", "Record not found for tenant.", 404);

        const existingGlossary = (existing.glossaryTermsJson as { lockedLikertGlossary?: string[] } | null)
          ?.lockedLikertGlossary;
        const evaluated = await evaluateTranslationQaBackCheck({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          input: {
            surveyLocaleKey: existing.surveyLocaleKey,
            sourceLocale: existing.sourceLocale,
            targetLocale: existing.targetLocale,
            sourceText: parsed.data.backTranslatedText,
            backTranslatedText: parsed.data.backTranslatedText,
            lockedLikertGlossary: parsed.data.lockedLikertGlossary ?? existingGlossary ?? [],
          },
        });
        const updated = await runtime.repositories.translationQa.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          evaluated.recordData
        );
        return jsonNoStore({ ok: true, feature: "R22-F71", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.translationQa.deleteByTenantAndId(tenantId, id)
        ),
    },

    f72TrustBoard: {
      GET: (request: Request) => handleGet(request, "R22-F72", (r) => r.repositories.trustBoard),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;

        const idem = checkIdempotency(auth.principal.tenantId, "R22-F72", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }

        const parsed = await parseJsonBody(request, TrustBoardCreateSchema);
        if (!parsed.ok) return parsed.response;

        try {
          const built = await buildBrandedTrustBoard({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            input: parsed.data,
          });
          const record = await runtime.repositories.trustBoard.upsert(
            auth.principal.tenantId,
            parsed.data.boardSlug,
            built.recordData
          );
          const body = {
            ok: true,
            feature: "R22-F72",
            record,
            publishedItems: built.publishedItems,
            event: built.event,
          };
          storeIdempotency(idem.cacheKey, 201, body);
          return jsonNoStore(body, 201);
        } catch (err) {
          if (err instanceof TrustBoardGateError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, TrustBoardUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const existing = await runtime.repositories.trustBoard.findByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id
        );
        if (!existing) return errorEnvelope("NOT_FOUND", "Trust board not found for tenant.", 404);

        try {
          const built = await buildBrandedTrustBoard({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            input: {
              boardSlug: existing.boardSlug,
              title: parsed.data.title ?? existing.title,
              items: parsed.data.items,
            },
          });
          const updated = await runtime.repositories.trustBoard.updateByTenantAndId(
            auth.principal.tenantId,
            parsed.data.id,
            built.recordData
          );
          return jsonNoStore({ ok: true, feature: "R22-F72", record: updated });
        } catch (err) {
          if (err instanceof TrustBoardGateError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.trustBoard.deleteByTenantAndId(tenantId, id)
        ),
    },

    f73QrSpikeBuffer: {
      GET: (request: Request) => handleGet(request, "R22-F73", (r) => r.repositories.qrSpikeBuffer),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;

        const idem = checkIdempotency(auth.principal.tenantId, "R22-F73", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }

        const parsed = await parseJsonBody(request, QrSpikeBufferCreateSchema);
        if (!parsed.ok) return parsed.response;

        const ingested = await ingestQrSpikeBatch({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          signingKey: runtime.signingKey,
          input: parsed.data,
        });
        const record = await runtime.repositories.qrSpikeBuffer.upsert(
          auth.principal.tenantId,
          parsed.data.eventKey,
          ingested.recordData
        );
        const body = {
          ok: true,
          feature: "R22-F73",
          record,
          ingestMode: ingested.ingestMode,
          retryScheduleMs: ingested.retryScheduleMs,
          event: ingested.event,
        };
        storeIdempotency(idem.cacheKey, 201, body);
        return jsonNoStore(body, 201);
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, QrSpikeBufferUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const updated = await runtime.repositories.qrSpikeBuffer.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          {
            queueLagMs: parsed.data.queueLagMs,
            ingestMode: parsed.data.acknowledgeFlush ? "batched_pg_upsert" : "async_receipt_queued",
            degraded: !parsed.data.acknowledgeFlush && parsed.data.queueLagMs > 500,
          }
        );
        if (!updated) return errorEnvelope("NOT_FOUND", "Spike buffer record not found.", 404);
        return jsonNoStore({ ok: true, feature: "R22-F73", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.qrSpikeBuffer.deleteByTenantAndId(tenantId, id)
        ),
    },

    f74AirGapBundle: {
      GET: (request: Request) => handleGet(request, "R22-F74", (r) => r.repositories.airGapBundle),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;

        const idem = checkIdempotency(auth.principal.tenantId, "R22-F74", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }

        const parsed = await parseJsonBody(request, AirGapBundleCreateSchema);
        if (!parsed.ok) return parsed.response;

        try {
          const provisioned = await provisionAirGapBundle({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            signingKey: runtime.signingKey,
            input: parsed.data,
          });
          const record = await runtime.repositories.airGapBundle.upsert(
            auth.principal.tenantId,
            parsed.data.bundleKey,
            provisioned.recordData
          );
          const body = {
            ok: true,
            feature: "R22-F74",
            record,
            helmValuesYaml: provisioned.helmValuesYaml,
            offlineSpicedbSchema: provisioned.offlineSpicedbSchema,
            event: provisioned.event,
          };
          storeIdempotency(idem.cacheKey, 201, body);
          return jsonNoStore(body, 201);
        } catch (err) {
          if (err instanceof AirGapPolicyError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, AirGapBundleUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const existing = await runtime.repositories.airGapBundle.findByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id
        );
        if (!existing) return errorEnvelope("NOT_FOUND", "Air-gap bundle not found for tenant.", 404);

        try {
          const provisioned = await provisionAirGapBundle({
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
            signingKey: runtime.signingKey,
            input: {
              bundleKey: existing.bundleKey,
              helmChartVersion: parsed.data.helmChartVersion,
              localR38Endpoint: parsed.data.localR38Endpoint,
              offlineSpicedbEnabled: parsed.data.offlineSpicedbEnabled,
              licensePayload: parsed.data.licensePayload,
              providedLicenseSignature: parsed.data.providedLicenseSignature,
            },
          });
          const updated = await runtime.repositories.airGapBundle.updateByTenantAndId(
            auth.principal.tenantId,
            parsed.data.id,
            provisioned.recordData
          );
          return jsonNoStore({
            ok: true,
            feature: "R22-F74",
            record: updated,
            helmValuesYaml: provisioned.helmValuesYaml,
          });
        } catch (err) {
          if (err instanceof AirGapPolicyError) {
            return errorEnvelope(err.code, err.message, err.status);
          }
          throw err;
        }
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.airGapBundle.deleteByTenantAndId(tenantId, id)
        ),
    },

    f75DsarErasure: {
      GET: (request: Request) => handleGet(request, "R22-F75", (r) => r.repositories.dsarErasure),
      POST: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;

        const idem = checkIdempotency(auth.principal.tenantId, "R22-F75", request);
        if (idem.cached) {
          return jsonNoStore(idem.cached.body, idem.cached.status, { "X-Idempotency-Replay": "true" });
        }

        const parsed = await parseJsonBody(request, DsarErasureCreateSchema);
        if (!parsed.ok) return parsed.response;

        const swept = await executeDsarErasureSweep({
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          signingKey: runtime.signingKey,
          input: parsed.data,
        });
        const record = await runtime.repositories.dsarErasure.upsert(
          auth.principal.tenantId,
          parsed.data.requestKey,
          swept.recordData
        );
        const body = {
          ok: true,
          feature: "R22-F75",
          record,
          purgedTables: swept.purgedTables,
          sanitizedRecords: swept.sanitizedRecords,
          event: swept.event,
        };
        storeIdempotency(idem.cacheKey, 201, body);
        return jsonNoStore(body, 201);
      },
      PATCH: async (request: Request) => {
        const runtime = getRuntime();
        const auth = await guardRequest(request, runtime, WRITE_ROLES);
        if (!auth.ok) return auth.response;
        const parsed = await parseJsonBody(request, DsarErasureUpdateSchema);
        if (!parsed.ok) return parsed.response;

        const updated = await runtime.repositories.dsarErasure.updateByTenantAndId(
          auth.principal.tenantId,
          parsed.data.id,
          { degraded: !parsed.data.attestationConfirmed }
        );
        if (!updated) return errorEnvelope("NOT_FOUND", "DSAR erasure record not found.", 404);
        return jsonNoStore({ ok: true, feature: "R22-F75", record: updated });
      },
      DELETE: (request: Request) =>
        handleDelete(request, (tenantId, id) =>
          getRuntime().repositories.dsarErasure.deleteByTenantAndId(tenantId, id)
        ),
    },
  };
}
