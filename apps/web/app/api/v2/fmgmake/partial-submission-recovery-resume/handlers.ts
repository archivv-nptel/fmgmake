import { z } from "zod";
import {
  type ActorContext,
  PartialRecoveryError,
  type PartialRecoveryService,
  type RebacRole,
  createPartialRecoveryService,
} from "../../../../../../../core/partial-recovery";

const RoleSchema = z.enum(["owner", "admin", "editor", "viewer", "system"]);

const DraftFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const AutosaveActionSchema = z.object({
  action: z.literal("autosave"),
  draftId: z.string().min(1).optional(),
  formId: z.string().min(1),
  respondentEmail: z.string().email(),
  currentPageIndex: z.number().int().min(0),
  totalPages: z.number().int().min(1),
  fields: z.record(z.string(), DraftFieldValueSchema),
  nowMs: z.number().int().positive().optional(),
});

const ResumeActionSchema = z.object({
  action: z.literal("resume"),
  resumeToken: z.string().min(1),
  nowMs: z.number().int().positive().optional(),
});

const CompleteActionSchema = z.object({
  action: z.literal("complete"),
  draftId: z.string().min(1),
  nowMs: z.number().int().positive().optional(),
});

const RemindActionSchema = z.object({
  action: z.literal("remind"),
  channel: z.enum(["R25_EMAIL", "R03_WEBHOOK"]),
  formId: z.string().min(1).optional(),
  minIdleMs: z.number().int().min(0).optional(),
  nowMs: z.number().int().positive().optional(),
});

const PostBodySchema = z.discriminatedUnion("action", [
  AutosaveActionSchema,
  ResumeActionSchema,
  CompleteActionSchema,
  RemindActionSchema,
]);

let defaultService: PartialRecoveryService = createPartialRecoveryService();

export function resetPartialRecoveryService(service?: PartialRecoveryService): void {
  defaultService = service ?? createPartialRecoveryService();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseOptionalNowMs(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new PartialRecoveryError("INVALID_INPUT", "nowMs query parameter must be a positive integer.", 400);
  }
  return parsed;
}

function extractActorContext(request: Request): ActorContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (!tenantId || !actorId) {
    throw new PartialRecoveryError(
      "UNAUTHORIZED",
      "Missing required x-tenant-id or x-actor-id headers.",
      401
    );
  }

  const roles: RebacRole[] = [];
  for (const candidate of rawRoles.split(",")) {
    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }
    const parsedRole = RoleSchema.safeParse(trimmed);
    if (!parsedRole.success) {
      throw new PartialRecoveryError("FORBIDDEN", `Unsupported ReBAC role "${trimmed}".`, 403);
    }
    roles.push(parsedRole.data);
  }

  if (roles.length === 0) {
    throw new PartialRecoveryError(
      "FORBIDDEN",
      "At least one valid ReBAC role is required in x-actor-roles.",
      403
    );
  }

  return { tenantId, actorId, roles };
}

function handleError(error: unknown): Response {
  if (error instanceof PartialRecoveryError) {
    return jsonResponse({ error: { code: error.code, message: error.message } }, error.statusCode);
  }
  return jsonResponse({ error: { code: "INTERNAL_ERROR", message: "Unexpected server error." } }, 500);
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PartialRecoveryError("INVALID_INPUT", "Request body must be valid JSON.", 400);
  }
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    const view = url.searchParams.get("view");
    const formId = url.searchParams.get("formId") ?? undefined;
    const nowMs = parseOptionalNowMs(url.searchParams.get("nowMs"));

    if (token) {
      const resumed = defaultService.resumeDraft(actor, token, nowMs);
      return jsonResponse({ data: resumed }, 200);
    }

    if (view === "stats") {
      const stats = defaultService.getCompletionLiftStats(actor, formId, nowMs);
      return jsonResponse({ data: stats }, 200);
    }

    const drafts = defaultService.listDrafts(actor, formId);
    return jsonResponse({ data: { drafts, count: drafts.length } }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const rawBody = await parseJsonBody(request);
    const parsed = PostBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Request body failed schema validation.",
            issues: parsed.error.issues,
          },
        },
        400
      );
    }

    const body = parsed.data;
    if (body.action === "autosave") {
      const result = defaultService.autosaveDraft(actor, {
        ...(body.draftId ? { draftId: body.draftId } : {}),
        formId: body.formId,
        respondentEmail: body.respondentEmail,
        currentPageIndex: body.currentPageIndex,
        totalPages: body.totalPages,
        fields: body.fields,
        ...(body.nowMs !== undefined ? { nowMs: body.nowMs } : {}),
      });
      return jsonResponse({ data: result }, 201);
    }

    if (body.action === "resume") {
      const result = defaultService.resumeDraft(actor, body.resumeToken, body.nowMs);
      return jsonResponse({ data: result }, 200);
    }

    if (body.action === "complete") {
      const draft = defaultService.completeDraft(actor, body.draftId, body.nowMs);
      return jsonResponse({ data: { draft } }, 200);
    }

    const reminders = defaultService.generateRecoveryReminders(actor, {
      channel: body.channel,
      ...(body.formId ? { formId: body.formId } : {}),
      ...(body.minIdleMs !== undefined ? { minIdleMs: body.minIdleMs } : {}),
      ...(body.nowMs !== undefined ? { nowMs: body.nowMs } : {}),
    });
    return jsonResponse({ data: { reminders, count: reminders.length } }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(request: Request): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const nowMs = parseOptionalNowMs(url.searchParams.get("nowMs"));
    const result = defaultService.purgeExpiredDrafts(actor, nowMs);
    return jsonResponse({ data: result }, 200);
  } catch (error) {
    return handleError(error);
  }
}
