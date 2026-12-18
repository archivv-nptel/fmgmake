import { z } from "zod";
import {
  AmpForEmailPollService,
  AmpPollServiceError,
  FEATURE_ID,
} from "../../../../../../../core/amp-for-email/index";
import type { ActorContext, ListPollsOptions } from "../../../../../../../core/amp-for-email/index";

const pollOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(200),
});

const createPollActionSchema = z.object({
  action: z.literal("create_poll"),
  question: z.string().min(1).max(400),
  options: z.array(pollOptionSchema).min(2).max(10),
  allowedSenders: z.array(z.string().email()).min(1).max(20),
  endpointBaseUrl: z.string().url(),
});

const castVoteActionSchema = z.object({
  action: z.literal("cast_vote"),
  pollId: z.string().min(1),
  optionId: z.string().min(1),
  voteToken: z.string().min(1),
  ampEmailSender: z.string().email().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

const setDegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  enabled: z.boolean(),
});

const postActionSchema = z.discriminatedUnion("action", [
  createPollActionSchema,
  castVoteActionSchema,
  setDegradedModeActionSchema,
]);

export function createDefaultPollService(): AmpForEmailPollService {
  return new AmpForEmailPollService();
}

export const defaultPollService = createDefaultPollService();

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function extractActor(request: Request): ActorContext {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (!actorId || !tenantId) {
    throw new AmpPollServiceError("UNAUTHORIZED", 401, "Missing required x-actor-id or x-tenant-id header.");
  }

  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return { actorId, tenantId, roles };
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof AmpPollServiceError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          featureId: FEATURE_ID,
        },
      },
      error.httpStatus
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected server error.",
        featureId: FEATURE_ID,
      },
    },
    500
  );
}

async function parseJsonPayload(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Invalid JSON request body.");
  }
}

export async function handleGet(request: Request, service: AmpForEmailPollService): Promise<Response> {
  try {
    const actor = extractActor(request);
    const url = new URL(request.url);
    const rawPollId = url.searchParams.get("pollId");
    const rawCursor = url.searchParams.get("cursor");
    const options: ListPollsOptions = {
      ...(rawPollId ? { pollId: rawPollId } : {}),
      ...(rawCursor ? { cursor: rawCursor } : {}),
    };
    const result = service.listPolls(actor, options);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handlePost(request: Request, service: AmpForEmailPollService): Promise<Response> {
  try {
    const actor = extractActor(request);
    const rawBody = await parseJsonPayload(request);
    const parsed = postActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AmpPollServiceError(
        "VALIDATION_ERROR",
        400,
        parsed.error.issues.map((issue) => issue.message).join("; ")
      );
    }

    const headerIdempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    const headerAmpSender = request.headers.get("AMP-Email-Sender")?.trim();
    const data = parsed.data;

    if (data.action === "create_poll") {
      const result = service.createPoll(actor, data, headerIdempotencyKey);
      return jsonResponse(result, result.deduplicated ? 200 : 201);
    }

    if (data.action === "cast_vote") {
      const idempotencyKey = headerIdempotencyKey ?? data.idempotencyKey?.trim() ?? "";
      const ampEmailSender = headerAmpSender ?? data.ampEmailSender?.trim() ?? "";
      if (!idempotencyKey || !ampEmailSender) {
        throw new AmpPollServiceError(
          "VALIDATION_ERROR",
          400,
          "Both Idempotency-Key and AMP-Email-Sender are required to cast a vote."
        );
      }
      const result = service.castVote(actor, {
        pollId: data.pollId,
        optionId: data.optionId,
        voteToken: data.voteToken,
        ampEmailSender,
        idempotencyKey,
      });
      return jsonResponse(result, 200);
    }

    const degradedResult = service.setDegradedMode(actor, data.enabled);
    return jsonResponse(degradedResult, 200);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handleDelete(request: Request, service: AmpForEmailPollService): Promise<Response> {
  try {
    const actor = extractActor(request);
    const url = new URL(request.url);
    const pollId = url.searchParams.get("pollId")?.trim();
    if (!pollId) {
      throw new AmpPollServiceError("VALIDATION_ERROR", 400, "Query parameter pollId is required.");
    }
    const result = service.closePoll(actor, pollId);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}
