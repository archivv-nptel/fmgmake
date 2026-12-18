import { z } from "zod";
import { defaultRealTimeService } from "../../../../../../../core/real-time/index";
import type {
  ActorContext,
  RealTimeSentimentClusteringService,
} from "../../../../../../../core/real-time/index";

const AnalyzeActionSchema = z.object({
  action: z.literal("analyze_response"),
  tenantId: z.string().min(1).optional(),
  responseId: z.string().min(1),
  surveyId: z.string().min(1),
  text: z.string().min(1).max(4000),
  observedLatencyMs: z.number().nonnegative().optional(),
});

const RecomputeActionSchema = z.object({
  action: z.literal("recompute_clusters"),
  tenantId: z.string().min(1).optional(),
});

const DegradedModeActionSchema = z.object({
  action: z.literal("set_degraded_mode"),
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
});

const PostBodySchema = z.discriminatedUnion("action", [
  AnalyzeActionSchema,
  RecomputeActionSchema,
  DegradedModeActionSchema,
]);

type PostBody = z.infer<typeof PostBodySchema>;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function parseRoles(rawRoles: string | null): readonly string[] {
  if (!rawRoles) {
    return [];
  }
  return rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
}

function extractActorContext(request: Request): ActorContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const roles = parseRoles(request.headers.get("x-actor-roles"));
  if (actorId.length === 0 || tenantId.length === 0 || roles.length === 0) {
    return null;
  }
  return { actorId, tenantId, roles };
}

function isCrossTenant(actor: ActorContext, requestedTenantId: string | null | undefined): boolean {
  if (!requestedTenantId) {
    return false;
  }
  return requestedTenantId !== actor.tenantId;
}

async function parseJsonRequest(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    const value: unknown = await request.json();
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function executePostAction(
  body: PostBody,
  tenantId: string,
  idempotencyKey: string | undefined,
  service: RealTimeSentimentClusteringService
): Response {
  if (body.action === "analyze_response") {
    const outcome = service.analyzeResponse({
      tenantId,
      responseId: body.responseId,
      surveyId: body.surveyId,
      text: body.text,
      idempotencyKey,
      observedLatencyMs: body.observedLatencyMs,
    });
    return jsonResponse(outcome, outcome.idempotentReplay ? 200 : 201);
  }
  if (body.action === "recompute_clusters") {
    const outcome = service.recomputeClusters(tenantId, idempotencyKey);
    return jsonResponse(outcome, 200);
  }
  const outcome = service.setDegradedMode(tenantId, body.enabled, idempotencyKey);
  return jsonResponse(outcome, 200);
}

export function handleGet(
  request: Request,
  service: RealTimeSentimentClusteringService = defaultRealTimeService
): Response {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse({ error: "unauthorized", message: "Missing ReBAC headers" }, 401);
  }

  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId");
  if (isCrossTenant(actor, requestedTenantId)) {
    return jsonResponse({ error: "forbidden", message: "Cross-tenant access denied" }, 403);
  }

  const overview = service.getOverview(actor.tenantId);
  return jsonResponse(overview, 200);
}

export async function handlePost(
  request: Request,
  service: RealTimeSentimentClusteringService = defaultRealTimeService
): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse({ error: "unauthorized", message: "Missing ReBAC headers" }, 401);
  }

  const parsedJson = await parseJsonRequest(request);
  if (!parsedJson.ok) {
    return jsonResponse({ error: "validation_error", message: "Invalid JSON body" }, 400);
  }

  const validated = PostBodySchema.safeParse(parsedJson.value);
  if (!validated.success) {
    return jsonResponse(
      {
        error: "validation_error",
        issues: validated.error.issues,
      },
      400
    );
  }

  if (isCrossTenant(actor, validated.data.tenantId)) {
    return jsonResponse({ error: "forbidden", message: "Cross-tenant access denied" }, 403);
  }

  const rawKey = request.headers.get("Idempotency-Key")?.trim();
  const idempotencyKey = rawKey && rawKey.length > 0 ? rawKey : undefined;
  return executePostAction(validated.data, actor.tenantId, idempotencyKey, service);
}

export function handleDelete(
  request: Request,
  service: RealTimeSentimentClusteringService = defaultRealTimeService
): Response {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse({ error: "unauthorized", message: "Missing ReBAC headers" }, 401);
  }

  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId");
  if (isCrossTenant(actor, requestedTenantId)) {
    return jsonResponse({ error: "forbidden", message: "Cross-tenant access denied" }, 403);
  }

  const clusterId = url.searchParams.get("clusterId")?.trim() ?? "";
  if (clusterId.length === 0) {
    return jsonResponse({ error: "validation_error", message: "Missing clusterId query parameter" }, 400);
  }

  if (service.hasClusterInOtherTenant(actor.tenantId, clusterId)) {
    return jsonResponse({ error: "forbidden", message: "Cross-tenant cluster deletion denied" }, 403);
  }

  const outcome = service.deleteCluster(actor.tenantId, clusterId);
  if (!outcome.deleted) {
    return jsonResponse({ error: "not_found", message: "Cluster not found" }, 404);
  }
  return jsonResponse(outcome, 200);
}
