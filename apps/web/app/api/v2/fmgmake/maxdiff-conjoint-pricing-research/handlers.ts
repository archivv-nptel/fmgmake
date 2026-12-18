import { z } from "zod";
import {
  MaxDiffConjointError,
  createMaxDiffConjointService,
} from "../../../../../../../core/maxdiff-conjoint";
import type {
  ActorContext,
  ActorRole,
  MaxDiffConjointService,
} from "../../../../../../../core/maxdiff-conjoint";

const ACTOR_ROLE_SCHEMA = z.enum(["owner", "admin", "analyst", "viewer"]);

const RESEARCH_ITEM_SCHEMA = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  attribute: z.string().min(1).optional(),
  priceDelta: z.number().finite().optional(),
});

const PRICE_POINT_SCHEMA = z.object({
  price: z.number().positive().finite(),
  label: z.string().min(1),
});

const CREATE_STUDY_BODY_SCHEMA = z.object({
  action: z.literal("create_study"),
  name: z.string().min(1),
  mode: z.enum(["maxdiff", "conjoint", "hybrid"]),
  currency: z.string().min(3).max(6).optional(),
  items: z.array(RESEARCH_ITEM_SCHEMA).min(3),
  itemsPerTask: z.number().int().min(3).max(5).optional(),
  requestedTasksPerRespondent: z.number().int().min(1).max(50).optional(),
  pricePoints: z.array(PRICE_POINT_SCHEMA).optional(),
  basePrice: z.number().positive().finite().optional(),
});

const TASK_CHOICE_SCHEMA = z.object({
  taskIndex: z.number().int().min(0),
  bestItemId: z.string().min(1),
  worstItemId: z.string().min(1),
  selectedPrice: z.number().positive().finite().optional(),
});

const SUBMIT_RESPONSE_BODY_SCHEMA = z.object({
  action: z.literal("submit_response"),
  studyId: z.string().min(1),
  respondentKey: z.string().min(1),
  choices: z.array(TASK_CHOICE_SCHEMA).min(1),
});

const EXPORT_R37_BODY_SCHEMA = z.object({
  action: z.literal("export_r37"),
  studyId: z.string().min(1),
});

const POST_BODY_SCHEMA = z.discriminatedUnion("action", [
  CREATE_STUDY_BODY_SCHEMA,
  SUBMIT_RESPONSE_BODY_SCHEMA,
  EXPORT_R37_BODY_SCHEMA,
]);

const DELETE_QUERY_SCHEMA = z.object({
  studyId: z.string().min(1),
});

let defaultService: MaxDiffConjointService = createMaxDiffConjointService();

export function resetDefaultService(service?: MaxDiffConjointService): void {
  defaultService = service ?? createMaxDiffConjointService();
}

function extractActorContext(request: Request): ActorContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const userId = request.headers.get("x-user-id")?.trim() ?? "";
  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "";

  if (tenantId.length === 0 || userId.length === 0) {
    throw new MaxDiffConjointError(
      "Missing x-tenant-id or x-user-id authentication headers",
      "UNAUTHORIZED",
      401
    );
  }

  const parsedRoles: ActorRole[] = [];
  for (const token of rawRoles.split(",")) {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const result = ACTOR_ROLE_SCHEMA.safeParse(trimmed);
    if (result.success) {
      parsedRoles.push(result.data);
    }
  }

  if (parsedRoles.length === 0) {
    throw new MaxDiffConjointError(
      "Header x-actor-roles must contain at least one valid role",
      "FORBIDDEN",
      403
    );
  }

  return { tenantId, userId, roles: parsedRoles };
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof MaxDiffConjointError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.statusCode }
    );
  }
  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: "Unexpected server error" } },
    { status: 500 }
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new MaxDiffConjointError("Request body must be valid JSON", "INVALID_JSON", 400);
  }
}

export async function handleGet(
  request: Request,
  service: MaxDiffConjointService = defaultService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const studyId = url.searchParams.get("studyId");
    const view = url.searchParams.get("view");

    if (studyId === null || studyId.trim().length === 0) {
      const studies = service.listStudies(actor);
      return Response.json({ studies }, { status: 200 });
    }

    if (view === "analysis") {
      const analysis = service.analyzeStudy(actor, studyId);
      return Response.json({ analysis }, { status: 200 });
    }

    if (view === "r37-export") {
      const exportPayload = service.exportR37Analytics(actor, studyId);
      return Response.json({ exportPayload }, { status: 200 });
    }

    const study = service.getStudy(actor, studyId);
    return Response.json({ study }, { status: 200 });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: MaxDiffConjointService = defaultService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const rawBody = await parseJsonBody(request);
    const parsed = POST_BODY_SCHEMA.safeParse(rawBody);

    if (!parsed.success) {
      return Response.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload",
            issues: parsed.error.issues,
          },
        },
        { status: 400 }
      );
    }

    const payload = parsed.data;
    if (payload.action === "create_study") {
      const study = service.createStudy(actor, {
        name: payload.name,
        mode: payload.mode,
        currency: payload.currency,
        items: payload.items,
        itemsPerTask: payload.itemsPerTask,
        requestedTasksPerRespondent: payload.requestedTasksPerRespondent,
        pricePoints: payload.pricePoints,
        basePrice: payload.basePrice,
      });
      return Response.json({ study }, { status: 201 });
    }

    if (payload.action === "submit_response") {
      const submission = service.submitResponse(actor, {
        studyId: payload.studyId,
        respondentKey: payload.respondentKey,
        choices: payload.choices,
      });
      return Response.json({ submission }, { status: 201 });
    }

    const exportPayload = service.exportR37Analytics(actor, payload.studyId);
    return Response.json({ exportPayload }, { status: 200 });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}

export async function handleDelete(
  request: Request,
  service: MaxDiffConjointService = defaultService
): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const parsed = DELETE_QUERY_SCHEMA.safeParse({
      studyId: url.searchParams.get("studyId") ?? "",
    });

    if (!parsed.success) {
      return Response.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Query parameter studyId is required",
          },
        },
        { status: 400 }
      );
    }

    const result = service.deleteStudy(actor, parsed.data.studyId);
    return Response.json(result, { status: 200 });
  } catch (error: unknown) {
    return toErrorResponse(error);
  }
}
