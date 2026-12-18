import { z } from "zod";
import { B2bHealthRollupError, B2bHealthRollupService } from "../../../../../../../core/b2b-health-rollups";
import type { TerritoryActor } from "../../../../../../../core/b2b-health-rollups";

const actorSchema = z.object({
  actorId: z.string().min(1),
  territories: z.array(z.string().min(1)).default([]),
  isAdmin: z.boolean().optional(),
});

const registerAccountActionSchema = z.object({
  action: z.literal("register_account"),
  actor: actorSchema.optional(),
  account: z.object({
    accountId: z.string().min(1).optional(),
    crmAccountId: z.string().min(1),
    name: z.string().min(1),
    domains: z.array(z.string().min(1)).min(1),
    territory: z.string().min(1),
    arrUsd: z.number().nonnegative(),
    parentAccountId: z.string().min(1).optional(),
  }),
});

const ingestResponseActionSchema = z.object({
  action: z.literal("ingest_response"),
  response: z.object({
    responseId: z.string().min(1).optional(),
    respondentEmail: z.string().email(),
    accountId: z.string().min(1).optional(),
    role: z.enum(["executive", "champion", "admin", "end_user"]),
    npsScore: z.number().int().min(0).max(10),
    vocSentimentScore: z.number().min(0).max(100),
    submittedAt: z.string().min(1).optional(),
  }),
});

const computeRollupActionSchema = z.object({
  action: z.literal("compute_rollup"),
  actor: actorSchema.optional(),
  territory: z.string().min(1).optional(),
  includeZeroResponseAccounts: z.boolean().optional(),
  generatedAt: z.string().min(1).optional(),
});

const postBodySchema = z.discriminatedUnion("action", [
  registerAccountActionSchema,
  ingestResponseActionSchema,
  computeRollupActionSchema,
]);

const defaultService = new B2bHealthRollupService();

export function resetB2bHealthRollupStore(): void {
  defaultService.reset();
}

function parseActorFromHeaders(request: Request): TerritoryActor {
  const actorId = request.headers.get("x-actor-id")?.trim() || "anonymous-actor";
  const rawTerritories = request.headers.get("x-actor-territories") ?? "";
  const territories = rawTerritories
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const isAdmin = request.headers.get("x-actor-admin")?.trim().toLowerCase() === "true";

  return { actorId, territories, isAdmin };
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof B2bHealthRollupError) {
    return Response.json(
      { ok: false, error: { code: error.code, message: error.message } },
      { status: error.statusCode }
    );
  }
  return Response.json(
    { ok: false, error: { code: "INTERNAL_ERROR", message: "Unexpected error" } },
    { status: 500 }
  );
}

async function parseJsonBody(
  request: Request
): Promise<
  | { readonly ok: true; readonly data: z.infer<typeof postBodySchema> }
  | { readonly ok: false; readonly response: Response }
> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return {
      ok: false,
      response: Response.json(
        { ok: false, error: { code: "INVALID_JSON", message: "Request body must be valid JSON" } },
        { status: 400 }
      ),
    };
  }

  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      ok: false,
      response: Response.json(
        {
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload",
            issues: parsed.error.issues,
          },
        },
        { status: 400 }
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const actor = parseActorFromHeaders(request);
    const url = new URL(request.url);
    const territory = url.searchParams.get("territory")?.trim() || undefined;
    const includeZeroParam = url.searchParams.get("includeZeroResponseAccounts");
    const includeZeroResponseAccounts =
      includeZeroParam === null ? true : includeZeroParam.toLowerCase() !== "false";

    const result = defaultService.computeRollup(actor, {
      ...(territory !== undefined ? { territory } : {}),
      includeZeroResponseAccounts,
    });

    return Response.json({ ok: true, data: result }, { status: 200 });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  const parsed = await parseJsonBody(request);
  if (!parsed.ok) {
    return parsed.response;
  }

  try {
    const headerActor = parseActorFromHeaders(request);
    const payload = parsed.data;

    if (payload.action === "register_account") {
      const actor = payload.actor ?? headerActor;
      const account = defaultService.registerAccount(actor, payload.account);
      return Response.json({ ok: true, data: account }, { status: 201 });
    }

    if (payload.action === "ingest_response") {
      const response = defaultService.ingestResponse(payload.response);
      return Response.json({ ok: true, data: response }, { status: 201 });
    }

    const actor = payload.actor ?? headerActor;
    const result = defaultService.computeRollup(actor, {
      ...(payload.territory !== undefined ? { territory: payload.territory } : {}),
      ...(payload.includeZeroResponseAccounts !== undefined
        ? { includeZeroResponseAccounts: payload.includeZeroResponseAccounts }
        : {}),
      ...(payload.generatedAt !== undefined ? { generatedAt: payload.generatedAt } : {}),
    });

    return Response.json({ ok: true, data: result }, { status: 200 });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function handleDelete(request: Request): Promise<Response> {
  try {
    const actor = parseActorFromHeaders(request);
    const url = new URL(request.url);
    const accountId = url.searchParams.get("accountId")?.trim();

    if (accountId && accountId.length > 0) {
      const deleted = defaultService.deleteAccount(actor, accountId);
      if (!deleted) {
        return Response.json(
          { ok: false, error: { code: "ACCOUNT_NOT_FOUND", message: `Account ${accountId} not found` } },
          { status: 404 }
        );
      }
      return Response.json({ ok: true, deleted: true, accountId }, { status: 200 });
    }

    if (actor.isAdmin !== true) {
      throw new B2bHealthRollupError(
        "TERRITORY_FORBIDDEN",
        "Admin authorization is required to reset all B2B health rollup state",
        403
      );
    }

    defaultService.reset();
    return Response.json({ ok: true, reset: true }, { status: 200 });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}
