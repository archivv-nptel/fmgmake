import { z } from "zod";
import {
  BranchingDagDefinitionSchema,
  CONTRACT_TIER,
  ConditionalBranchingService,
  ConditionalServiceError,
  EvaluateBranchInputSchema,
  FEATURE_ID,
} from "../../../../../../../core/conditional";
import type { ActorContext } from "../../../../../../../core/conditional";

const RegisterDagActionSchema = z.object({
  action: z.literal("register_dag"),
  dag: BranchingDagDefinitionSchema,
});

const EvaluateBranchActionSchema = z.object({
  action: z.literal("evaluate_branch"),
  evaluation: EvaluateBranchInputSchema,
});

const SetDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  enabled: z.boolean(),
});

const PostBodySchema = z.discriminatedUnion("action", [
  RegisterDagActionSchema,
  EvaluateBranchActionSchema,
  SetDegradedModeActionSchema,
]);

let defaultService = new ConditionalBranchingService();

export function resetDefaultConditionalService(): void {
  defaultService = new ConditionalBranchingService();
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-feature-id": FEATURE_ID,
      "x-contract-tier": CONTRACT_TIER,
    },
  });
}

function extractActorContext(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";
  const roles = rolesHeader
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  if (actorId.length === 0 || tenantId.length === 0 || roles.length === 0) {
    throw new ConditionalServiceError(
      "UNAUTHORIZED",
      401,
      "Missing required ReBAC authentication headers (x-actor-id, x-tenant-id, x-actor-roles)."
    );
  }

  return { actorId, tenantId, roles };
}

function extractIdempotencyKey(request: Request): string {
  const key = request.headers.get("idempotency-key")?.trim() ?? "";
  if (key.length === 0) {
    throw new ConditionalServiceError("VALIDATION_ERROR", 400, "Missing required Idempotency-Key header.");
  }
  return key;
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ConditionalServiceError("VALIDATION_ERROR", 400, "Request body must be valid JSON.");
  }
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof ConditionalServiceError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      },
      error.statusCode
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request payload failed schema validation.",
          details: error.issues.map((issue) => issue.message),
        },
      },
      400
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected server error.",
      },
    },
    500
  );
}

export async function handleGet(
  request: Request,
  service: ConditionalBranchingService = defaultService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const result = service.listDags(actor);
    return jsonResponse(result, 200);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: ConditionalBranchingService = defaultService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const idempotencyKey = extractIdempotencyKey(request);
    const rawBody = await parseJsonBody(request);
    const parsed = PostBodySchema.parse(rawBody);

    if (parsed.action === "register_dag") {
      const result = service.registerDag(actor, parsed.dag, idempotencyKey);
      return jsonResponse(result, result.deduplicated ? 200 : 201);
    }

    if (parsed.action === "evaluate_branch") {
      const result = service.evaluateBranch(actor, parsed.evaluation, idempotencyKey);
      return jsonResponse(result, 200);
    }

    const result = service.setDegradedMode(actor, parsed.enabled, idempotencyKey);
    return jsonResponse(result, 200);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function handleDelete(
  request: Request,
  service: ConditionalBranchingService = defaultService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const dagId = url.searchParams.get("dagId")?.trim() ?? "";

    if (dagId.length === 0) {
      throw new ConditionalServiceError("VALIDATION_ERROR", 400, "Query parameter dagId is required.");
    }

    const result = service.deleteDag(actor, dagId);
    return jsonResponse(result, 200);
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}
