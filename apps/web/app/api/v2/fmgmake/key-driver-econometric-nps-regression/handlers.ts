import { z } from "zod";
import {
  NpsRegressionError,
  NpsRegressionService,
  type RebacActorContext,
  type RebacRole,
} from "../../../../../../../core/nps-regression";

const RebacRoleSchema = z.enum(["viewer", "analyst", "admin"]);

const ObservationSchema = z.object({
  observationId: z.string().min(1),
  segmentLabel: z.string().min(1).optional(),
  npsScore: z.number().finite().min(-100).max(100),
  revenueUsd: z.number().finite().min(0),
  driverScores: z.record(z.string().min(1), z.number().finite()),
});

const RunRegressionBodySchema = z.object({
  cohortId: z.string().min(1),
  cohortName: z.string().min(1),
  periodLabel: z.string().min(1),
  driverKeys: z.array(z.string().min(1)).min(1),
  observations: z.array(ObservationSchema).min(2),
  sampleSize: z.number().int().positive().optional(),
  ridgeLambda: z.number().finite().min(0).optional(),
  revenuePerNpsPointUsd: z.number().finite().optional(),
  recordedAtIso: z.string().min(1).optional(),
});

const DeleteBodySchema = z.object({
  runId: z.string().min(1),
});

const defaultService = new NpsRegressionService();

export function resetNpsRegressionHandlerStore(): void {
  defaultService.clearAll();
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseActorHeaders(request: Request): RebacActorContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (tenantId.length === 0 || actorId.length === 0 || rolesHeader.length === 0) {
    throw new NpsRegressionError(
      "UNAUTHORIZED",
      "Headers x-tenant-id, x-actor-id, and x-actor-roles are required."
    );
  }

  const rawRoles = rolesHeader
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const parsedRoles: RebacRole[] = [];
  for (const candidate of rawRoles) {
    const parsed = RebacRoleSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new NpsRegressionError("UNAUTHORIZED", `Invalid ReBAC role: "${candidate}".`);
    }
    parsedRoles.push(parsed.data);
  }

  if (parsedRoles.length === 0) {
    throw new NpsRegressionError("UNAUTHORIZED", "At least one valid ReBAC role is required.");
  }

  return { tenantId, actorId, roles: parsedRoles };
}

function mapServiceError(error: unknown): Response {
  if (error instanceof NpsRegressionError) {
    const statusMap: Readonly<Record<NpsRegressionError["code"], number>> = {
      UNAUTHORIZED: 401,
      FORBIDDEN: 403,
      VALIDATION_ERROR: 400,
      NOT_FOUND: 404,
    };
    return jsonResponse({ error: { code: error.code, message: error.message } }, statusMap[error.code]);
  }
  return jsonResponse(
    { error: { code: "INTERNAL_ERROR", message: "Unexpected error processing request." } },
    500
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new NpsRegressionError("VALIDATION_ERROR", "Request body must be valid JSON.");
  }
}

export async function handleGet(
  request: Request,
  service: NpsRegressionService = defaultService
): Promise<Response> {
  try {
    const actor = parseActorHeaders(request);
    const url = new URL(request.url);
    const runId = url.searchParams.get("runId")?.trim() ?? "";

    if (runId.length > 0) {
      const record = service.getRun(actor, runId);
      if (record === null) {
        return jsonResponse(
          { error: { code: "NOT_FOUND", message: `Regression run "${runId}" not found.` } },
          404
        );
      }
      return jsonResponse({ data: record }, 200);
    }

    const runs = service.listRuns(actor);
    return jsonResponse({ data: runs, count: runs.length }, 200);
  } catch (error: unknown) {
    return mapServiceError(error);
  }
}

export async function handlePost(
  request: Request,
  service: NpsRegressionService = defaultService
): Promise<Response> {
  try {
    const actor = parseActorHeaders(request);
    const rawBody = await parseJsonBody(request);
    const parsed = RunRegressionBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid NPS regression request payload.",
            issues: parsed.error.issues,
          },
        },
        400
      );
    }

    const result = service.runRegression(actor, parsed.data);
    return jsonResponse({ data: result }, 201);
  } catch (error: unknown) {
    return mapServiceError(error);
  }
}

async function resolveDeleteRunId(request: Request): Promise<string> {
  const url = new URL(request.url);
  const queryRunId = url.searchParams.get("runId")?.trim() ?? "";
  if (queryRunId.length > 0) {
    return queryRunId;
  }

  const rawBody = await parseJsonBody(request);
  const parsed = DeleteBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new NpsRegressionError("VALIDATION_ERROR", "A valid runId query parameter or body is required.");
  }
  return parsed.data.runId;
}

export async function handleDelete(
  request: Request,
  service: NpsRegressionService = defaultService
): Promise<Response> {
  try {
    const actor = parseActorHeaders(request);
    const runId = await resolveDeleteRunId(request);
    const deleted = service.deleteRun(actor, runId);

    if (!deleted) {
      return jsonResponse(
        { error: { code: "NOT_FOUND", message: `Regression run "${runId}" not found.` } },
        404
      );
    }

    return jsonResponse({ deleted: true, runId }, 200);
  } catch (error: unknown) {
    return mapServiceError(error);
  }
}
