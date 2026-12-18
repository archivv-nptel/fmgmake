import { z } from "zod";
import {
  ZeroMtuMeteringError,
  defaultZeroMtuMeteringService,
} from "../../../../../../../core/zero-mtu-metering";
import type {
  RebacActorContext,
  RebacRole,
  ZeroMtuMeteringService,
} from "../../../../../../../core/zero-mtu-metering";

const REBAC_ROLES = ["owner", "admin", "billing_admin", "analyst", "member"] as const;

const rebacRoleSchema = z.enum(REBAC_ROLES);

const billingPeriodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "billingPeriod must be YYYY-MM");

const postSubmissionSchema = z.object({
  tenantId: z.string().min(1),
  responseId: z.string().min(1),
  formId: z.string().min(1),
  billingPeriod: billingPeriodSchema,
  monthlyActiveUsersObserved: z.number().finite().min(0),
  recordedAt: z.string().datetime().optional(),
  signals: z.object({
    botScore: z.number().finite().min(0).max(1),
    honeypotTripped: z.boolean(),
    idempotencyKey: z.string().min(1),
    sourceIpHash: z.string().min(1).optional(),
  }),
});

const getQuerySchema = z.object({
  tenantId: z.string().min(1),
  billingPeriod: billingPeriodSchema,
});

const deleteQuerySchema = z.object({
  tenantId: z.string().min(1),
  billingPeriod: billingPeriodSchema.optional(),
});

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseRolesHeader(rawRoles: string | null): RebacRole[] {
  if (!rawRoles) {
    return [];
  }
  const parsed: RebacRole[] = [];
  for (const token of rawRoles.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) {
      continue;
    }
    const result = rebacRoleSchema.safeParse(trimmed);
    if (result.success) {
      parsed.push(result.data);
    }
  }
  return parsed;
}

function parsePermissionsHeader(rawPermissions: string | null): string[] {
  if (!rawPermissions) {
    return [];
  }
  return rawPermissions
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function extractActorContext(request: Request): RebacActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (!actorId || !tenantId) {
    throw new ZeroMtuMeteringError("UNAUTHORIZED", "Missing required x-actor-id or x-tenant-id header.", 401);
  }
  return {
    actorId,
    tenantId,
    roles: parseRolesHeader(request.headers.get("x-actor-roles")),
    permissions: parsePermissionsHeader(request.headers.get("x-actor-permissions")),
  };
}

function handleError(error: unknown): Response {
  if (error instanceof ZeroMtuMeteringError) {
    return jsonResponse({ error: error.code, message: error.message }, error.statusCode);
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "INVALID_INPUT",
        message: "Request validation failed.",
        issues: error.issues,
      },
      400
    );
  }
  return jsonResponse({ error: "INTERNAL_ERROR", message: "Unexpected metering error." }, 500);
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ZeroMtuMeteringError("INVALID_INPUT", "Request body must be valid JSON.", 400);
  }
}

export async function handleGet(
  request: Request,
  service: ZeroMtuMeteringService = defaultZeroMtuMeteringService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const query = getQuerySchema.parse({
      tenantId: url.searchParams.get("tenantId") ?? actor.tenantId,
      billingPeriod: url.searchParams.get("billingPeriod") ?? "",
    });

    const summary = service.generateR20BillingExport(actor, query.tenantId, query.billingPeriod);
    const chain = service.verifyLedgerChain(actor, query.tenantId);
    const entries = service.listLedgerEntries(actor, query.tenantId, query.billingPeriod);

    return jsonResponse({ summary, chain, entries }, 200);
  } catch (error: unknown) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: ZeroMtuMeteringService = defaultZeroMtuMeteringService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const rawBody = await readJsonBody(request);
    const payload = postSubmissionSchema.parse(rawBody);

    const signals = payload.signals.sourceIpHash
      ? {
          botScore: payload.signals.botScore,
          honeypotTripped: payload.signals.honeypotTripped,
          idempotencyKey: payload.signals.idempotencyKey,
          sourceIpHash: payload.signals.sourceIpHash,
        }
      : {
          botScore: payload.signals.botScore,
          honeypotTripped: payload.signals.honeypotTripped,
          idempotencyKey: payload.signals.idempotencyKey,
        };

    const input = payload.recordedAt
      ? {
          responseId: payload.responseId,
          formId: payload.formId,
          billingPeriod: payload.billingPeriod,
          monthlyActiveUsersObserved: payload.monthlyActiveUsersObserved,
          recordedAt: payload.recordedAt,
          signals,
        }
      : {
          responseId: payload.responseId,
          formId: payload.formId,
          billingPeriod: payload.billingPeriod,
          monthlyActiveUsersObserved: payload.monthlyActiveUsersObserved,
          signals,
        };

    const decision = service.recordResponse(actor, payload.tenantId, input);
    return jsonResponse({ decision }, 201);
  } catch (error: unknown) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  service: ZeroMtuMeteringService = defaultZeroMtuMeteringService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const rawBillingPeriod = url.searchParams.get("billingPeriod");
    const query = deleteQuerySchema.parse(
      rawBillingPeriod
        ? {
            tenantId: url.searchParams.get("tenantId") ?? actor.tenantId,
            billingPeriod: rawBillingPeriod,
          }
        : {
            tenantId: url.searchParams.get("tenantId") ?? actor.tenantId,
          }
    );

    const result = service.purgeTenantLedger(actor, query.tenantId, query.billingPeriod);
    return jsonResponse(result, 200);
  } catch (error: unknown) {
    return handleError(error);
  }
}
