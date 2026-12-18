import { z } from "zod";
import {
  EmployeeExSuiteService,
  ExSuiteError,
  R08_E2EE_PROTOCOL,
} from "../../../../../../../core/employee-ex-suite";
import type { ExActorRole, RebacActorContext } from "../../../../../../../core/employee-ex-suite";

const actorRoleSchema = z.enum(["hr_admin", "ex_analyst", "people_manager", "employee"]);

const orgUnitSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  parentId: z.string().min(1).nullable(),
});

const e2eeEnvelopeSchema = z.object({
  protocol: z.literal(R08_E2EE_PROTOCOL),
  keyId: z.string().min(1),
  algorithm: z.enum(["AES-256-GCM", "XChaCha20-Poly1305"]),
  ciphertextDigest: z.string().min(1),
  nonce: z.string().min(1),
  encryptedAt: z.string().min(1),
});

const createCycleBodySchema = z.object({
  action: z.literal("create_cycle"),
  title: z.string().min(1),
  mode: z.enum(["pulse", "review_360"]),
  kThreshold: z.number().int().min(1).optional(),
  orgUnits: z.array(orgUnitSchema).min(1),
  createdAt: z.string().min(1).optional(),
});

const submitResponseBodySchema = z.object({
  action: z.literal("submit_response"),
  cycleId: z.string().min(1),
  orgUnitId: z.string().min(1),
  respondentId: z.string().min(1),
  scores: z.record(z.string().min(1), z.number().min(1).max(5)),
  themes: z.array(z.string()),
  e2eeEnvelope: e2eeEnvelopeSchema,
  submittedAt: z.string().min(1).optional(),
});

const postRequestBodySchema = z.discriminatedUnion("action", [
  createCycleBodySchema,
  submitResponseBodySchema,
]);

const defaultService = new EmployeeExSuiteService();

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseCsvHeader(raw: string | null): string[] {
  if (raw === null) {
    return [];
  }
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function extractActorContext(request: Request): RebacActorContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rawRoles = parseCsvHeader(request.headers.get("x-actor-roles"));
  const allowedUnitsHeader = request.headers.get("x-allowed-org-units");

  if (tenantId.length === 0 || actorId.length === 0) {
    throw new ExSuiteError(
      "VALIDATION_ERROR",
      400,
      "Missing required ReBAC headers: x-tenant-id and x-actor-id."
    );
  }

  const rolesResult = z.array(actorRoleSchema).min(1).safeParse(rawRoles);
  if (!rolesResult.success) {
    throw new ExSuiteError("FORBIDDEN_ROLE", 403, "Missing or invalid ReBAC role header: x-actor-roles.");
  }

  const roles: readonly ExActorRole[] = rolesResult.data;
  if (allowedUnitsHeader !== null) {
    return {
      tenantId,
      actorId,
      roles,
      allowedOrgUnitIds: parseCsvHeader(allowedUnitsHeader),
    };
  }
  return { tenantId, actorId, roles };
}

function handleError(error: unknown): Response {
  if (error instanceof ExSuiteError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ExSuiteError("VALIDATION_ERROR", 400, "Request body must be valid JSON.");
  }
}

export function resetEmployeeExSuiteStore(): void {
  defaultService.clear();
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const cycleId = url.searchParams.get("cycleId")?.trim() ?? "";

    if (cycleId.length > 0) {
      const report = defaultService.getAggregateReport(actor, cycleId);
      return jsonResponse({ report }, 200);
    }

    const cycles = defaultService.listCycles(actor);
    return jsonResponse({ cycles }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const rawBody = await parseJsonBody(request);
    const parsed = postRequestBodySchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid request payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400
      );
    }

    if (parsed.data.action === "create_cycle") {
      const cycle = defaultService.createCycle(actor, {
        title: parsed.data.title,
        mode: parsed.data.mode,
        orgUnits: parsed.data.orgUnits,
        ...(parsed.data.kThreshold !== undefined ? { kThreshold: parsed.data.kThreshold } : {}),
        ...(parsed.data.createdAt !== undefined ? { createdAt: parsed.data.createdAt } : {}),
      });
      return jsonResponse({ cycle }, 201);
    }

    const receipt = defaultService.submitResponse(actor, {
      cycleId: parsed.data.cycleId,
      orgUnitId: parsed.data.orgUnitId,
      respondentId: parsed.data.respondentId,
      scores: parsed.data.scores,
      themes: parsed.data.themes,
      e2eeEnvelope: parsed.data.e2eeEnvelope,
      ...(parsed.data.submittedAt !== undefined ? { submittedAt: parsed.data.submittedAt } : {}),
    });
    return jsonResponse({ receipt }, 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(request: Request): Promise<Response> {
  try {
    const actor = extractActorContext(request);
    const url = new URL(request.url);
    const cycleId = url.searchParams.get("cycleId")?.trim() ?? "";

    if (cycleId.length === 0) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, "Missing required query parameter: cycleId.");
    }

    const result = defaultService.deleteCycle(actor, cycleId);
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
