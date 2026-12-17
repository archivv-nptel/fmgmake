import {
  CrdtAuthorizationError,
  type CrdtCollabService,
  type CrdtOperation,
  CrdtValidationError,
  type CrdtValue,
  type CursorPosition,
  type PresenceStatus,
  type RebacActor,
  type RebacRole,
  type StateVector,
  createCrdtCollabService,
} from "../../../../../../../collab/crdt/index";

let singletonService: CrdtCollabService = createCrdtCollabService();

export function getCrdtService(): CrdtCollabService {
  return singletonService;
}

export function resetCrdtService(): CrdtCollabService {
  singletonService = createCrdtCollabService();
  return singletonService;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function parseActor(raw: unknown): RebacActor | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const userId = readString(raw, "userId");
  const tenantId = readString(raw, "tenantId");
  if (!userId || !tenantId) {
    return undefined;
  }
  return { userId, tenantId };
}

function parseRole(raw: unknown): RebacRole | undefined {
  if (raw === "owner" || raw === "editor" || raw === "viewer") {
    return raw;
  }
  return undefined;
}

function parsePresenceStatus(raw: unknown): PresenceStatus | undefined {
  if (raw === "active" || raw === "idle" || raw === "away") {
    return raw;
  }
  return undefined;
}

function parseStateVector(raw: unknown): StateVector | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const vector: StateVector = {};
  for (const [clientId, clock] of Object.entries(raw)) {
    if (typeof clock !== "number" || !Number.isInteger(clock) || clock < 0) {
      return undefined;
    }
    vector[clientId] = clock;
  }
  return vector;
}

function parseCrdtValue(
  raw: unknown
): { readonly valid: true; readonly value: CrdtValue } | { readonly valid: false } {
  if (raw === null || typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
    return { valid: true, value: raw };
  }
  return { valid: false };
}

function parseOperation(raw: unknown): CrdtOperation | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const opId = readString(raw, "opId");
  const clientId = readString(raw, "clientId");
  const clock = readNumber(raw, "clock");
  const path = readString(raw, "path");
  const timestampMs = readNumber(raw, "timestampMs");
  const parsedValue = parseCrdtValue(raw["value"]);
  if (!opId || !clientId || clock === undefined || !path || timestampMs === undefined || !parsedValue.valid) {
    return undefined;
  }
  const deleted = readBoolean(raw, "deleted");
  return {
    opId,
    clientId,
    clock,
    path,
    value: parsedValue.value,
    timestampMs,
    ...(deleted !== undefined ? { deleted } : {}),
  };
}

function parseOperations(raw: unknown): CrdtOperation[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const operations: CrdtOperation[] = [];
  for (const item of raw) {
    const parsed = parseOperation(item);
    if (!parsed) {
      return undefined;
    }
    operations.push(parsed);
  }
  return operations;
}

function parseCursor(raw: unknown): CursorPosition | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const x = readNumber(raw, "x");
  const y = readNumber(raw, "y");
  if (x === undefined || y === undefined) {
    return undefined;
  }
  const nodeId = readString(raw, "nodeId");
  const selectionStart = readNumber(raw, "selectionStart");
  const selectionEnd = readNumber(raw, "selectionEnd");
  return {
    x,
    y,
    ...(nodeId !== undefined ? { nodeId } : {}),
    ...(selectionStart !== undefined ? { selectionStart } : {}),
    ...(selectionEnd !== undefined ? { selectionEnd } : {}),
  };
}

function mapErrorResponse(error: unknown): Response {
  if (error instanceof CrdtAuthorizationError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  if (error instanceof CrdtValidationError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  const message = error instanceof Error ? error.message : "Unexpected CRDT handler error";
  return jsonResponse({ error: message, code: "CRDT_INTERNAL_ERROR" }, 500);
}

function readQueryActorAndDoc(searchParams: URLSearchParams): {
  readonly actor: RebacActor;
  readonly documentId: string;
} {
  const tenantId = searchParams.get("tenantId") ?? "";
  const userId = searchParams.get("userId") ?? "";
  const documentId = searchParams.get("documentId") ?? "";
  if (!tenantId || !userId || !documentId) {
    throw new CrdtValidationError("tenantId, userId, and documentId query parameters are required");
  }
  return { actor: { tenantId, userId }, documentId };
}

function handleGetStatus(service: CrdtCollabService): Response {
  return jsonResponse({
    status: "ok",
    ownership: service.getOwnershipMetadata(),
    relayHealthy: service.isRelayHealthy(),
    sla: service.getSlaSummary(),
  });
}

function handleGetSnapshot(service: CrdtCollabService, params: URLSearchParams): Response {
  const { actor, documentId } = readQueryActorAndDoc(params);
  const snapshot = service.getSnapshot(actor, documentId);
  return jsonResponse({
    found: snapshot !== undefined,
    snapshot: snapshot ?? null,
    relayHealthy: service.isRelayHealthy(),
  });
}

function handleGetPresence(service: CrdtCollabService, params: URLSearchParams): Response {
  const { actor, documentId } = readQueryActorAndDoc(params);
  const activeEditors = service.listPresence(actor, documentId);
  return jsonResponse({
    documentId,
    tenantId: actor.tenantId,
    editorCount: activeEditors.length,
    activeEditors,
  });
}

function handleGetEvents(service: CrdtCollabService, params: URLSearchParams): Response {
  const documentId = params.get("documentId") ?? undefined;
  const events = service.listCloudEvents(documentId);
  return jsonResponse({
    count: events.length,
    events,
  });
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const service = getCrdtService();
    const url = new URL(request.url);
    const view = url.searchParams.get("view") ?? "status";
    switch (view) {
      case "status":
        return handleGetStatus(service);
      case "snapshot":
        return handleGetSnapshot(service, url.searchParams);
      case "presence":
        return handleGetPresence(service, url.searchParams);
      case "sla":
        return jsonResponse({ sla: service.getSlaSummary() });
      case "events":
        return handleGetEvents(service, url.searchParams);
      default:
        throw new CrdtValidationError(`Unsupported view parameter: ${view}`);
    }
  } catch (error) {
    return mapErrorResponse(error);
  }
}

function handleGrantAccess(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const tenantId = readString(body, "tenantId");
  const documentId = readString(body, "documentId");
  const userId = readString(body, "userId");
  const role = parseRole(body["role"]);
  if (!tenantId || !documentId || !userId || !role) {
    throw new CrdtValidationError("grant_access requires tenantId, documentId, userId, and valid role");
  }
  service.grantAccess({ tenantId, documentId, userId, role });
  return jsonResponse({ granted: true, tenantId, documentId, userId, role }, 201);
}

function handleApplyDelta(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const actor = parseActor(body["actor"]);
  const documentId = readString(body, "documentId");
  const operations = parseOperations(body["operations"]);
  if (!actor || !documentId || !operations) {
    throw new CrdtValidationError("apply_delta requires valid actor, documentId, and operations");
  }
  const remoteStateVector =
    body["remoteStateVector"] !== undefined ? parseStateVector(body["remoteStateVector"]) : undefined;
  if (body["remoteStateVector"] !== undefined && !remoteStateVector) {
    throw new CrdtValidationError("remoteStateVector must map client IDs to non-negative integers");
  }
  const propagationMs = readNumber(body, "propagationMs");
  const result = service.applyDelta({
    actor,
    documentId,
    operations,
    ...(remoteStateVector !== undefined ? { remoteStateVector } : {}),
    ...(propagationMs !== undefined ? { propagationMs } : {}),
  });
  return jsonResponse(result, result.degraded ? 202 : 200);
}

function handleComputeDelta(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const actor = parseActor(body["actor"]);
  const documentId = readString(body, "documentId");
  const remoteStateVector = parseStateVector(body["remoteStateVector"]);
  if (!actor || !documentId || !remoteStateVector) {
    throw new CrdtValidationError("compute_delta requires valid actor, documentId, and remoteStateVector");
  }
  const result = service.computeDelta({ actor, documentId, remoteStateVector });
  return jsonResponse(result);
}

function handleUpdatePresence(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const actor = parseActor(body["actor"]);
  const documentId = readString(body, "documentId");
  const clientId = readString(body, "clientId");
  const displayName = readString(body, "displayName");
  const color = readString(body, "color");
  const cursor = parseCursor(body["cursor"]);
  if (!actor || !documentId || !clientId || !displayName || !color || !cursor) {
    throw new CrdtValidationError(
      "update_presence requires valid actor, documentId, clientId, displayName, color, and cursor"
    );
  }
  const status = parsePresenceStatus(body["status"]);
  const result = service.updatePresence({
    actor,
    documentId,
    clientId,
    displayName,
    color,
    cursor,
    ...(status !== undefined ? { status } : {}),
  });
  return jsonResponse(result);
}

function handleRemovePresence(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const actor = parseActor(body["actor"]);
  const documentId = readString(body, "documentId");
  const clientId = readString(body, "clientId");
  if (!actor || !documentId || !clientId) {
    throw new CrdtValidationError("remove_presence requires valid actor, documentId, and clientId");
  }
  const result = service.removePresence({ actor, documentId, clientId });
  return jsonResponse(result);
}

function handleFlushOfflineQueue(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const actor = parseActor(body["actor"]);
  const documentId = readString(body, "documentId");
  if (!actor || !documentId) {
    throw new CrdtValidationError("flush_offline_queue requires valid actor and documentId");
  }
  const result = service.flushOfflineQueue(actor, documentId);
  return jsonResponse(result);
}

function handleSetRelayHealth(service: CrdtCollabService, body: Record<string, unknown>): Response {
  const healthy = readBoolean(body, "healthy");
  if (healthy === undefined) {
    throw new CrdtValidationError("set_relay_health requires boolean healthy");
  }
  service.setRelayHealth(healthy);
  return jsonResponse({ relayHealthy: service.isRelayHealthy() });
}

function dispatchPostAction(
  service: CrdtCollabService,
  action: string,
  body: Record<string, unknown>
): Response {
  switch (action) {
    case "grant_access":
      return handleGrantAccess(service, body);
    case "apply_delta":
      return handleApplyDelta(service, body);
    case "compute_delta":
      return handleComputeDelta(service, body);
    case "update_presence":
      return handleUpdatePresence(service, body);
    case "remove_presence":
      return handleRemovePresence(service, body);
    case "flush_offline_queue":
      return handleFlushOfflineQueue(service, body);
    case "set_relay_health":
      return handleSetRelayHealth(service, body);
    default:
      throw new CrdtValidationError(`Unsupported action: ${action}`);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const rawBody: unknown = await request.json();
    if (!isRecord(rawBody)) {
      throw new CrdtValidationError("Request body must be a JSON object");
    }
    const action = readString(rawBody, "action");
    if (!action) {
      throw new CrdtValidationError("action field is required");
    }
    return dispatchPostAction(getCrdtService(), action, rawBody);
  } catch (error) {
    return mapErrorResponse(error);
  }
}
