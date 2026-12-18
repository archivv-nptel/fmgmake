import { z } from "zod";
import {
  IntakeEsignError,
  IntakeEsignService,
  createDefaultIntakeEsignService,
} from "../../../../../../../core/intake-esign";
import type { EnvelopeLifecycleState, RebacActorContext } from "../../../../../../../core/intake-esign";

const ComplianceProfileSchema = z.enum(["eIDAS", "ESIGN", "HIPAA"]);
const ServiceHealthSchema = z.enum(["healthy", "degraded", "down"]);
const LifecycleStateSchema = z.enum(["queued_outbox", "sent_for_signature", "signed", "voided"]);
const RebacRoleSchema = z.enum(["owner", "admin", "operator", "auditor", "viewer"]);

const SignerSchema = z.object({
  signerId: z.string().min(1),
  fullName: z.string().min(1),
  email: z.string().email(),
  role: z.string().min(1),
});

const IntakePayloadSchema = z.object({
  submissionId: z.string().min(1),
  formId: z.string().min(1),
  submittedAtMs: z.number().int().nonnegative(),
  complianceProfile: ComplianceProfileSchema,
  documentTitle: z.string().min(1),
  signers: z.array(SignerSchema).min(1),
  fields: z.record(z.string(), z.unknown()),
});

const PostBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ingest"),
    payload: IntakePayloadSchema,
  }),
  z.object({
    action: z.literal("drain_outbox"),
    force: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("mark_signed"),
    envelopeId: z.string().min(1),
    signerId: z.string().min(1),
  }),
  z.object({
    action: z.literal("set_health"),
    health: ServiceHealthSchema,
  }),
]);

const DeleteBodySchema = z.object({
  envelopeId: z.string().min(1),
  reason: z.string().optional(),
});

let serviceInstance: IntakeEsignService = createDefaultIntakeEsignService();

export function resetIntakeEsignServiceForTests(customService?: IntakeEsignService): void {
  serviceInstance = customService ?? createDefaultIntakeEsignService();
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function parseActorContext(request: Request): RebacActorContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rawRole = request.headers.get("x-actor-role")?.trim() ?? "";

  if (tenantId.length === 0 || actorId.length === 0) {
    throw new IntakeEsignError(
      "UNAUTHORIZED",
      "Missing required ReBAC headers: x-tenant-id and x-actor-id.",
      401
    );
  }

  const parsedRole = RebacRoleSchema.safeParse(rawRole);
  if (!parsedRole.success) {
    throw new IntakeEsignError("UNAUTHORIZED", "Invalid or missing x-actor-role header.", 401);
  }

  return {
    tenantId,
    actorId,
    role: parsedRole.data,
  };
}

function handleError(error: unknown): Response {
  if (error instanceof IntakeEsignError) {
    return jsonResponse({ error: { code: error.code, message: error.message } }, error.httpStatus);
  }
  return jsonResponse({ error: { code: "INTERNAL_ERROR", message: "Unexpected server error." } }, 500);
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new IntakeEsignError("INVALID_PAYLOAD", "Request body must be valid JSON.", 400);
  }
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const actor = parseActorContext(request);
    const url = new URL(request.url);
    const envelopeId = url.searchParams.get("envelopeId");

    if (envelopeId !== null && envelopeId.trim().length > 0) {
      const envelope = serviceInstance.getEnvelope(actor, envelopeId.trim());
      return jsonResponse({ envelope, r33Health: serviceInstance.getR33Health() }, 200);
    }

    const rawState = url.searchParams.get("state");
    let stateFilter: EnvelopeLifecycleState | undefined;
    if (rawState !== null && rawState.trim().length > 0) {
      const parsedState = LifecycleStateSchema.safeParse(rawState.trim());
      if (!parsedState.success) {
        return jsonResponse(
          {
            error: {
              code: "INVALID_PAYLOAD",
              message: "Invalid state query parameter.",
            },
          },
          400
        );
      }
      stateFilter = parsedState.data;
    }

    const envelopes = serviceInstance.listEnvelopes(
      actor,
      stateFilter !== undefined ? { state: stateFilter } : {}
    );
    return jsonResponse({ envelopes, r33Health: serviceInstance.getR33Health() }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const actor = parseActorContext(request);
    const rawBody = await readJsonBody(request);
    const parsed = PostBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "INVALID_PAYLOAD",
            message: "Request body failed validation.",
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          },
        },
        400
      );
    }

    const command = parsed.data;
    if (command.action === "ingest") {
      const envelope = serviceInstance.ingestIntakeWebhook(actor, command.payload);
      return jsonResponse({ envelope }, 201);
    }

    if (command.action === "drain_outbox") {
      const result = serviceInstance.drainOutbox(
        actor,
        command.force !== undefined ? { force: command.force } : {}
      );
      return jsonResponse({ result, r33Health: serviceInstance.getR33Health() }, 200);
    }

    if (command.action === "mark_signed") {
      const envelope = serviceInstance.markSigned(actor, command.envelopeId, command.signerId);
      return jsonResponse({ envelope }, 200);
    }

    const r33Health = serviceInstance.setR33Health(actor, command.health);
    return jsonResponse({ r33Health }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(request: Request): Promise<Response> {
  try {
    const actor = parseActorContext(request);
    const url = new URL(request.url);
    const queryEnvelopeId = url.searchParams.get("envelopeId");

    if (queryEnvelopeId !== null && queryEnvelopeId.trim().length > 0) {
      const reason = url.searchParams.get("reason") ?? "";
      const envelope = serviceInstance.voidEnvelope(actor, queryEnvelopeId.trim(), reason);
      return jsonResponse({ envelope }, 200);
    }

    const rawBody = await readJsonBody(request);
    const parsed = DeleteBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "INVALID_PAYLOAD",
            message: "DELETE requires envelopeId query param or JSON body.",
          },
        },
        400
      );
    }

    const envelope = serviceInstance.voidEnvelope(actor, parsed.data.envelopeId, parsed.data.reason ?? "");
    return jsonResponse({ envelope }, 200);
  } catch (error) {
    return handleError(error);
  }
}
