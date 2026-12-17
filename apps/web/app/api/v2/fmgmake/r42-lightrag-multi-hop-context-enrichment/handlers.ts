import {
  type EntityType,
  type ExtractedEdgeDraft,
  type ExtractedEntityDraft,
  GraphRagAccessError,
  GraphRagService,
  GraphRagValidationError,
  type GraphStoreAvailability,
  GraphStoreUnavailableError,
  type RebacContext,
  type RebacPermission,
} from "../../../../../../../ai/graph-rag/index";

const VALID_ENTITY_TYPES: readonly EntityType[] = [
  "concept",
  "person",
  "organization",
  "document",
  "system",
  "metric",
];

const VALID_PERMISSIONS: readonly RebacPermission[] = ["graph:read", "graph:write", "graph:admin"];

const VALID_AVAILABILITIES: readonly GraphStoreAvailability[] = ["healthy", "degraded_1hop", "unavailable"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEntityType(value: unknown): value is EntityType {
  return typeof value === "string" && VALID_ENTITY_TYPES.some((candidate) => candidate === value);
}

function isRebacPermission(value: unknown): value is RebacPermission {
  return typeof value === "string" && VALID_PERMISSIONS.some((candidate) => candidate === value);
}

function isAvailability(value: unknown): value is GraphStoreAvailability {
  return typeof value === "string" && VALID_AVAILABILITIES.some((candidate) => candidate === value);
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new GraphRagValidationError(`Field '${key}' must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new GraphRagValidationError(`Field '${key}' must be a finite number`);
  }
  return value;
}

function readOptionalStringArray(record: Record<string, unknown>, key: string): string[] | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new GraphRagValidationError(`Field '${key}' must be an array of strings`);
  }
  return value;
}

function parseRebacContext(value: unknown): RebacContext {
  if (!isRecord(value)) {
    throw new GraphRagValidationError("Field 'context' must be an object");
  }
  const tenantId = readRequiredString(value, "tenantId");
  const actorId = readRequiredString(value, "actorId");
  const rawPermissions = value["permissions"];
  if (!Array.isArray(rawPermissions)) {
    throw new GraphRagValidationError("Field 'context.permissions' must be an array");
  }

  const permissions: RebacPermission[] = [];
  for (const item of rawPermissions) {
    if (!isRebacPermission(item)) {
      throw new GraphRagValidationError("Invalid ReBAC permission in context");
    }
    permissions.push(item);
  }

  const allowedResourceIds = readOptionalStringArray(value, "allowedResourceIds");
  return {
    tenantId,
    actorId,
    permissions,
    ...(allowedResourceIds ? { allowedResourceIds } : {}),
  };
}

function parseEntityDrafts(value: unknown): ExtractedEntityDraft[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new GraphRagValidationError("Field 'entities' must be an array");
  }
  const drafts: ExtractedEntityDraft[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new GraphRagValidationError("Each entity draft must be an object");
    }
    const label = readRequiredString(entry, "label");
    const rawType = entry["entityType"];
    const summary = typeof entry["summary"] === "string" ? entry["summary"] : undefined;
    const keywords = readOptionalStringArray(entry, "keywords");
    drafts.push({
      label,
      ...(isEntityType(rawType) ? { entityType: rawType } : {}),
      ...(summary ? { summary } : {}),
      ...(keywords ? { keywords } : {}),
    });
  }
  return drafts;
}

function parseEdgeDrafts(value: unknown): ExtractedEdgeDraft[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new GraphRagValidationError("Field 'edges' must be an array");
  }
  const drafts: ExtractedEdgeDraft[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new GraphRagValidationError("Each edge draft must be an object");
    }
    const fromLabel = readRequiredString(entry, "fromLabel");
    const toLabel = readRequiredString(entry, "toLabel");
    const relation = readRequiredString(entry, "relation");
    const weight = readOptionalNumber(entry, "weight");
    drafts.push({
      fromLabel,
      toLabel,
      relation,
      ...(weight !== undefined ? { weight } : {}),
    });
  }
  return drafts;
}

function parseMaxHops(value: unknown): 1 | 2 | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === 1 || value === 2) {
    return value;
  }
  throw new GraphRagValidationError("Field 'maxHops' must be 1 or 2");
}

function handleSyncAction(service: GraphRagService, body: Record<string, unknown>): Response {
  const context = parseRebacContext(body["context"]);
  const sourceDocumentId = readRequiredString(body, "sourceDocumentId");
  const resourceId = readRequiredString(body, "resourceId");
  const text = readRequiredString(body, "text");
  const entities = parseEntityDrafts(body["entities"]);
  const edges = parseEdgeDrafts(body["edges"]);

  const result = service.syncDocument({
    context,
    sourceDocumentId,
    resourceId,
    text,
    ...(entities ? { entities } : {}),
    ...(edges ? { edges } : {}),
  });
  return Response.json({ ok: true, data: result }, { status: 200 });
}

function handleEnrichAction(service: GraphRagService, body: Record<string, unknown>): Response {
  const context = parseRebacContext(body["context"]);
  const query = readRequiredString(body, "query");
  const maxHops = parseMaxHops(body["maxHops"]);
  const topK = readOptionalNumber(body, "topK");
  const minScore = readOptionalNumber(body, "minScore");

  const result = service.queryEnrichedContext({
    context,
    query,
    ...(maxHops !== undefined ? { maxHops } : {}),
    ...(topK !== undefined ? { topK } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
  });
  return Response.json({ ok: true, data: result }, { status: 200 });
}

function handleSetAvailabilityAction(service: GraphRagService, body: Record<string, unknown>): Response {
  const context = parseRebacContext(body["context"]);
  if (!context.permissions.includes("graph:admin")) {
    throw new GraphRagAccessError(
      `Actor ${context.actorId} requires graph:admin to change graph availability`
    );
  }
  const availability = body["availability"];
  if (!isAvailability(availability)) {
    throw new GraphRagValidationError(
      "Field 'availability' must be 'healthy', 'degraded_1hop', or 'unavailable'"
    );
  }
  service.setAvailability(availability);
  return Response.json({ ok: true, data: { availability: service.getAvailability() } }, { status: 200 });
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof GraphRagValidationError) {
    return Response.json({ ok: false, error: error.message }, { status: 400 });
  }
  if (error instanceof GraphRagAccessError) {
    return Response.json({ ok: false, error: error.message }, { status: 403 });
  }
  if (error instanceof GraphStoreUnavailableError) {
    return Response.json({ ok: false, error: error.message }, { status: 503 });
  }
  return Response.json({ ok: false, error: "Unexpected error processing LightRAG request" }, { status: 500 });
}

function readHeaderContext(request: Request): RebacContext {
  const tenantId = request.headers.get("x-tenant-id") ?? "";
  const actorId = request.headers.get("x-actor-id") ?? "";
  const rawPerms = (request.headers.get("x-rebac-permissions") ?? "graph:read")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const permissions: RebacPermission[] = [];
  for (const entry of rawPerms) {
    if (isRebacPermission(entry)) {
      permissions.push(entry);
    }
  }
  return { tenantId, actorId, permissions };
}

export interface GraphRagRouteHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
  readonly service: GraphRagService;
}

export function createGraphRagRouteHandlers(
  serviceInstance: GraphRagService = new GraphRagService()
): GraphRagRouteHandlers {
  async function handleGet(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.searchParams.get("view") === "events") {
        const context = readHeaderContext(request);
        const events = serviceInstance.listCloudEvents(context);
        return Response.json({ ok: true, data: { events } }, { status: 200 });
      }
      return Response.json({ ok: true, data: serviceInstance.getStatus() }, { status: 200 });
    } catch (error: unknown) {
      return mapErrorToResponse(error);
    }
  }

  async function handlePost(request: Request): Promise<Response> {
    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      return Response.json({ ok: false, error: "Request body must be valid JSON" }, { status: 400 });
    }

    if (!isRecord(parsedBody)) {
      return Response.json({ ok: false, error: "Request body must be a JSON object" }, { status: 400 });
    }

    try {
      const action = readRequiredString(parsedBody, "action");
      if (action === "sync") {
        return handleSyncAction(serviceInstance, parsedBody);
      }
      if (action === "enrich") {
        return handleEnrichAction(serviceInstance, parsedBody);
      }
      if (action === "set_availability") {
        return handleSetAvailabilityAction(serviceInstance, parsedBody);
      }
      throw new GraphRagValidationError(`Unsupported action '${action}'`);
    } catch (error: unknown) {
      return mapErrorToResponse(error);
    }
  }

  return {
    handleGet,
    handlePost,
    service: serviceInstance,
  };
}

const defaultHandlers = createGraphRagRouteHandlers();

export const handleGet = defaultHandlers.handleGet;
export const handlePost = defaultHandlers.handlePost;
export const defaultGraphRagService = defaultHandlers.service;
