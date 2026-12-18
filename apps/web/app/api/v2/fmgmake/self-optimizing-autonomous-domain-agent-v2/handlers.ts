import { z } from "zod";
import {
  AutonomousAgentError,
  autonomousDomainAgentV2Service,
} from "../../../../../../../ai/autonomous-v2/index";
import type {
  ActorContext,
  AutonomousDomainAgentV2Service,
} from "../../../../../../../ai/autonomous-v2/index";

const startRunSchema = z.object({
  action: z.literal("start_run"),
  surveyId: z.string().trim().min(1).max(128),
  proposedPrompt: z.string().trim().min(1).max(4000),
  impactScore: z.number().min(0).max(1),
  mutationsRequested: z.number().int().min(1).max(50).optional(),
  maxMutationBudget: z.number().int().min(1).max(50).optional(),
  hitlApprovalThreshold: z.number().min(0).max(1).optional(),
  humanApproved: z.boolean().optional(),
  tenantId: z.string().trim().min(1).max(128).optional(),
});

const evaluateRewardSchema = z.object({
  action: z.literal("evaluate_reward"),
  runId: z.string().trim().min(1).max(128),
  completionRateDelta: z.number().min(-1).max(1),
  dropoffReduction: z.number().min(-1).max(1),
  sentimentLift: z.number().min(-1).max(1),
  sampleSize: z.number().int().min(1).max(10_000_000),
});

const rollbackRunSchema = z.object({
  action: z.literal("rollback_run"),
  runId: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(500),
  targetPolicyVersion: z.string().trim().min(1).max(32).optional(),
});

const setDegradedModeSchema = z.object({
  action: z.literal("set_degraded_mode"),
  enabled: z.boolean(),
  reason: z.string().trim().min(1).max(500),
});

const postPayloadSchema = z.discriminatedUnion("action", [
  startRunSchema,
  evaluateRewardSchema,
  rollbackRunSchema,
  setDegradedModeSchema,
]);

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function extractActorContext(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (!actorId || !tenantId) {
    throw new AutonomousAgentError(
      "UNAUTHORIZED",
      401,
      "Missing required authentication headers: x-actor-id and x-tenant-id."
    );
  }

  const roles = rolesHeader
    ? rolesHeader
        .split(",")
        .map((role) => role.trim())
        .filter((role) => role.length > 0)
    : [];

  return {
    actorId,
    tenantId,
    roles,
  };
}

function handleError(error: unknown): Response {
  if (error instanceof AutonomousAgentError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details ?? null,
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
          issues: error.issues,
        },
      },
      400
    );
  }

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error while processing autonomous agent v2 request.",
      },
    },
    500
  );
}

export function handleGet(
  request: Request,
  service: AutonomousDomainAgentV2Service = autonomousDomainAgentV2Service
): Response {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const surveyId = url.searchParams.get("surveyId")?.trim() || undefined;
    const data = service.listRuns(actor, { runId, surveyId });
    return jsonResponse(data, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: AutonomousDomainAgentV2Service = autonomousDomainAgentV2Service
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new AutonomousAgentError("VALIDATION_ERROR", 400, "Request body must be valid JSON.");
    }

    const parsed = postPayloadSchema.parse(rawBody);

    switch (parsed.action) {
      case "start_run": {
        const outcome = service.startRun(actor, {
          surveyId: parsed.surveyId,
          proposedPrompt: parsed.proposedPrompt,
          impactScore: parsed.impactScore,
          mutationsRequested: parsed.mutationsRequested,
          maxMutationBudget: parsed.maxMutationBudget,
          hitlApprovalThreshold: parsed.hitlApprovalThreshold,
          humanApproved: parsed.humanApproved,
          tenantId: parsed.tenantId,
        });
        return jsonResponse(outcome, 201);
      }
      case "evaluate_reward": {
        const outcome = service.evaluateReward(actor, {
          runId: parsed.runId,
          completionRateDelta: parsed.completionRateDelta,
          dropoffReduction: parsed.dropoffReduction,
          sentimentLift: parsed.sentimentLift,
          sampleSize: parsed.sampleSize,
        });
        return jsonResponse(outcome, 200);
      }
      case "rollback_run": {
        const outcome = service.rollbackRun(actor, {
          runId: parsed.runId,
          reason: parsed.reason,
          targetPolicyVersion: parsed.targetPolicyVersion,
        });
        return jsonResponse(outcome, 200);
      }
      case "set_degraded_mode": {
        const outcome = service.setDegradedMode(actor, {
          enabled: parsed.enabled,
          reason: parsed.reason,
        });
        return jsonResponse(outcome, 200);
      }
    }
  } catch (error) {
    return handleError(error);
  }
}

export function handleDelete(
  request: Request,
  service: AutonomousDomainAgentV2Service = autonomousDomainAgentV2Service
): Response {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const runId = url.searchParams.get("runId")?.trim() ?? "";

    if (!runId) {
      throw new AutonomousAgentError("VALIDATION_ERROR", 400, "Missing required query parameter: runId.");
    }

    const outcome = service.cancelRun(actor, runId);
    return jsonResponse(outcome, 200);
  } catch (error) {
    return handleError(error);
  }
}
