import { z } from "zod";
import type { ActorContext, ZeroPiiConsentLedgerService } from "../../../../../../../core/hipaa-gdpr/index";
import {
  ConsentLedgerError,
  ConsentRegimeSchema,
  defaultConsentLedgerService,
} from "../../../../../../../core/hipaa-gdpr/index";

const RecordConsentActionSchema = z.object({
  action: z.literal("record_consent"),
  tenantId: z.string().trim().min(1).optional(),
  subjectToken: z.string().trim().min(1).max(256),
  regime: ConsentRegimeSchema,
  policyVersion: z.string().trim().min(1).max(64),
  purposeCode: z.string().trim().min(1).max(64),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  notes: z.string().max(500).optional(),
});

const VerifyConsentActionSchema = z.object({
  action: z.literal("verify_consent"),
  tenantId: z.string().trim().min(1).optional(),
  subjectToken: z.string().trim().min(1).max(256),
  regime: ConsentRegimeSchema,
  policyVersion: z.string().trim().min(1).max(64).optional(),
});

const SetDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().trim().min(1).optional(),
  degraded: z.boolean(),
  reason: z.string().trim().min(1).max(256).optional(),
});

const PostBodySchema = z.discriminatedUnion("action", [
  RecordConsentActionSchema,
  VerifyConsentActionSchema,
  SetDegradedModeActionSchema,
]);

type PostActionPayload = z.infer<typeof PostBodySchema>;

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(err: unknown): Response {
  if (err instanceof ConsentLedgerError) {
    return jsonResponse(
      {
        error: err.code,
        message: err.message,
        details: err.details,
      },
      err.status
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "Unexpected consent ledger error",
    },
    500
  );
}

function extractActorContext(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles") ?? "";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  if (!actorId || !tenantId) {
    throw new ConsentLedgerError("UNAUTHORIZED", 401, "Missing required x-actor-id or x-tenant-id header");
  }

  return { actorId, tenantId, roles };
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ConsentLedgerError("VALIDATION_ERROR", 400, "Request body must be valid JSON");
  }
}

function dispatchPostAction(
  actor: ActorContext,
  payload: PostActionPayload,
  headerIdempotencyKey: string | null,
  service: ZeroPiiConsentLedgerService
): Response {
  if (payload.action === "record_consent") {
    const idempotencyKey = headerIdempotencyKey?.trim() || payload.idempotencyKey?.trim() || "";
    if (!idempotencyKey) {
      throw new ConsentLedgerError(
        "VALIDATION_ERROR",
        400,
        "Idempotency-Key header or idempotencyKey field is required"
      );
    }

    const result = service.recordConsent(actor, {
      tenantId: payload.tenantId,
      subjectToken: payload.subjectToken,
      regime: payload.regime,
      policyVersion: payload.policyVersion,
      purposeCode: payload.purposeCode,
      retentionDays: payload.retentionDays,
      idempotencyKey,
      notes: payload.notes,
    });
    return jsonResponse(result, result.deduplicated ? 200 : 201);
  }

  if (payload.action === "verify_consent") {
    const verification = service.verifyConsent(actor, {
      tenantId: payload.tenantId,
      subjectToken: payload.subjectToken,
      regime: payload.regime,
      policyVersion: payload.policyVersion,
    });
    return jsonResponse(verification, 200);
  }

  const degradedMode = service.setDegradedMode(actor, {
    tenantId: payload.tenantId,
    degraded: payload.degraded,
    reason: payload.reason,
  });
  return jsonResponse({ degradedMode }, 200);
}

export async function handleGet(
  request: Request,
  service: ZeroPiiConsentLedgerService = defaultConsentLedgerService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
    const summary = service.getLedgerSummary(actor, requestedTenantId);
    return jsonResponse(summary, 200);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handlePost(
  request: Request,
  service: ZeroPiiConsentLedgerService = defaultConsentLedgerService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const rawBody = await parseJsonBody(request);
    const parsed = PostBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ConsentLedgerError(
        "VALIDATION_ERROR",
        400,
        "Invalid action payload",
        parsed.error.issues.map((issue) => issue.message)
      );
    }

    return dispatchPostAction(actor, parsed.data, request.headers.get("idempotency-key"), service);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleDelete(
  request: Request,
  service: ZeroPiiConsentLedgerService = defaultConsentLedgerService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId");
    if (requestedTenantId && requestedTenantId !== actor.tenantId) {
      throw new ConsentLedgerError("FORBIDDEN", 403, "Cross-tenant consent erasure denied");
    }

    const receiptId = url.searchParams.get("receiptId")?.trim() ?? "";
    if (!receiptId) {
      throw new ConsentLedgerError("VALIDATION_ERROR", 400, "Missing required receiptId query parameter");
    }

    const reason = url.searchParams.get("reason")?.trim() || undefined;
    const receipt = service.eraseConsent(actor, { receiptId, reason });
    return jsonResponse({ receipt }, 200);
  } catch (err) {
    return errorResponse(err);
  }
}
