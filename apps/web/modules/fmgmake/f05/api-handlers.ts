import {
  type FmgMakeRole,
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
} from "../../api/v2/fmgmake-auth";
import { type ProductionRebacService, type RebacTupleRecord } from "./f01-rebac";
import { type ProductionMicroSurveyService } from "./f02-micro-surveys";
import { ProbingConflictError, type ProductionProbingService } from "./f03-probing";
import { type ProductionSentimentService } from "./f04-sentiment";
import { type BranchDagRecord, type ProductionBranchingService } from "./f05-branching";

export interface Batch1Services {
  readonly rebac: ProductionRebacService;
  readonly microSurveys: ProductionMicroSurveyService;
  readonly probing: ProductionProbingService;
  readonly sentiment: ProductionSentimentService;
  readonly branching: ProductionBranchingService;
}

export interface Batch1HandlerDeps {
  readonly services: Batch1Services;
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (orgId: string) => PrincipalResolver;
}

const READ_ROLES: readonly FmgMakeRole[] = ["viewer", "analyst", "editor", "admin", "owner"];
const WRITE_ROLES: readonly FmgMakeRole[] = ["editor", "admin", "owner"];
const ADMIN_ROLES: readonly FmgMakeRole[] = ["admin", "owner"];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function handleBatch1Get(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: READ_ROLES,
    requestedTenantId,
    resolvePrincipal: deps.resolvePrincipal,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const feature = url.searchParams.get("feature");
  const { tenantId } = auth.principal;

  if (feature === "rebac") {
    const allowed = await deps.services.rebac.checkPermission({
      tenantId,
      objectType: url.searchParams.get("objectType") ?? "survey",
      objectId: url.searchParams.get("objectId") ?? "",
      subjectType: url.searchParams.get("subjectType") ?? "user",
      subjectId: url.searchParams.get("subjectId") ?? auth.principal.actorId,
      requiredRelation: (url.searchParams.get("relation") as RebacTupleRecord["relation"]) ?? "viewer",
    });
    return jsonResponse({ feature: "rebac", tenantId, allowed });
  }

  if (feature === "sentiment") {
    const clusters = await deps.services.sentiment.recomputeClusters(tenantId);
    return jsonResponse({ feature: "sentiment", tenantId, clusters });
  }

  if (feature === "probing") {
    return jsonResponse({
      feature: "probing",
      tenantId,
      degraded: deps.services.probing.isTenantDegraded(tenantId),
    });
  }

  return jsonResponse({
    batch: "R22-F01..R22-F05",
    tenantId,
    actorId: auth.principal.actorId,
    modules: ["rebac", "micro_surveys", "probing", "sentiment", "branching"],
  });
}

async function dispatchPostFeature(
  feature: string,
  tenantId: string,
  payload: Record<string, unknown>,
  services: Batch1Services
): Promise<Response> {
  const handlers: Record<string, () => Promise<Response>> = {
    rebac: async () => {
      const tuple = await services.rebac.writeTuple({
        tenantId,
        objectType: String(payload.objectType ?? "survey"),
        objectId: String(payload.objectId ?? ""),
        relation: (payload.relation as RebacTupleRecord["relation"]) ?? "viewer",
        subjectType: String(payload.subjectType ?? "user"),
        subjectId: String(payload.subjectId ?? ""),
      });
      return jsonResponse({ feature, tuple }, 201);
    },
    micro_surveys: async () => {
      const result = await services.microSurveys.evaluateTrigger({
        tenantId,
        userId: String(payload.userId ?? ""),
        route: String(payload.route ?? "/"),
        triggerType:
          (payload.triggerType as "page_view" | "rage_click" | "checkout_drop" | "custom_event") ??
          "page_view",
        nowMs: typeof payload.nowMs === "number" ? payload.nowMs : Date.now(),
      });
      return jsonResponse({ feature, ...result }, 200);
    },
    probing: async () => {
      const session = await services.probing.submitTurn({
        tenantId,
        sessionId: String(payload.sessionId ?? ""),
        expectedVersion: Number(payload.expectedVersion ?? 0),
        answerText: String(payload.answerText ?? ""),
        nowMs: typeof payload.nowMs === "number" ? payload.nowMs : Date.now(),
      });
      return jsonResponse({ feature, session }, 200);
    },
    sentiment: async () => {
      const result = await services.sentiment.ingestAndRecompute({
        id: String(payload.id ?? crypto.randomUUID()),
        tenantId,
        themeKey: String(payload.themeKey ?? ""),
        score: typeof payload.score === "number" ? payload.score : undefined,
        responseText: typeof payload.responseText === "string" ? payload.responseText : undefined,
      });
      return jsonResponse({ feature, ...result }, 201);
    },
    branching: async () => {
      const dag = await services.branching.registerDag({
        tenantId,
        dagId: String(payload.dagId ?? ""),
        nodes: Array.isArray(payload.nodes) ? (payload.nodes as string[]) : [],
        edges: Array.isArray(payload.edges) ? (payload.edges as BranchDagRecord["edges"]) : [],
      });
      return jsonResponse({ feature, dag }, 201);
    },
  };
  const handler = handlers[feature];
  return handler
    ? handler()
    : jsonResponse({ code: "UNSUPPORTED_FEATURE", error: "Unknown Batch 1 feature." }, 400);
}

export async function handleBatch1Post(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const payload = await parseJsonObject(request);
  if (!payload) {
    return jsonResponse({ code: "INVALID_JSON", error: "Request body must be a JSON object." }, 400);
  }

  const requestedTenantId = typeof payload.tenantId === "string" ? payload.tenantId : undefined;
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: WRITE_ROLES,
    requestedTenantId,
    resolvePrincipal: deps.resolvePrincipal,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const feature = typeof payload.feature === "string" ? payload.feature : "";
  try {
    return await dispatchPostFeature(feature, auth.principal.tenantId, payload, deps.services);
  } catch (err) {
    if (err instanceof ProbingConflictError) {
      return jsonResponse({ code: "VERSION_CONFLICT", error: err.message }, 409);
    }
    const message = err instanceof Error ? err.message : "Operation failed.";
    return jsonResponse({ code: "BAD_REQUEST", error: message }, 400);
  }
}

export async function handleBatch1Delete(request: Request, deps: Batch1HandlerDeps): Promise<Response> {
  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
  const auth = await authenticateFmgMakeRequest(request, {
    requiredRoles: ADMIN_ROLES,
    requestedTenantId,
    resolvePrincipal: deps.resolvePrincipal,
  });
  if (!auth.ok) return buildAuthErrorResponse(auth);

  const feature = url.searchParams.get("feature");
  const { tenantId } = auth.principal;

  if (feature === "sentiment") {
    const themeKey = url.searchParams.get("themeKey") ?? "";
    const deleted = await deps.services.sentiment.deleteClusterAndResponses(tenantId, themeKey);
    return jsonResponse({ feature, tenantId, themeKey, deleted }, 200);
  }

  if (feature === "rebac") {
    const revoked = await deps.services.rebac.revokeTuple({
      tenantId,
      objectType: url.searchParams.get("objectType") ?? "survey",
      objectId: url.searchParams.get("objectId") ?? "",
      relation: (url.searchParams.get("relation") as RebacTupleRecord["relation"]) ?? "viewer",
      subjectType: url.searchParams.get("subjectType") ?? "user",
      subjectId: url.searchParams.get("subjectId") ?? "",
    });
    return jsonResponse({ feature, tenantId, revoked }, 200);
  }

  return jsonResponse({ code: "UNSUPPORTED_FEATURE", error: "DELETE supports sentiment or rebac." }, 400);
}
