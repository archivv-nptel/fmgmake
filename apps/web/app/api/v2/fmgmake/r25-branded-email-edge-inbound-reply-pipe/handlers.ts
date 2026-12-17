import {
  ADAPTER_TIER,
  API_ROUTE_PATH,
  type ActorContext,
  type BrandedDomainPolicy,
  BrandedEmailEdgeService,
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  DELIVERY_LOG_TABLE,
  type DeliveryStatus,
  type EmailPermission,
  EmailServiceError,
  FEATURE_ID,
  type MtaStsMode,
  OWNERSHIP_CODE,
  OWNER_RING,
  type SpoolEntryStatus,
  type SuppressionReason,
} from "../../../../../../../comms/email/index";

const ALL_PERMISSIONS: readonly EmailPermission[] = [
  "comms:email:dispatch",
  "comms:email:inbound",
  "comms:email:suppress",
  "comms:email:spool:drain",
  "comms:email:read",
  "comms:email:admin",
];

const DELIVERY_STATUS_SET = new Set<string>([
  "dispatched",
  "spooled",
  "dead_letter",
  "suppressed",
  "bounced",
  "correlated",
]);

const SPOOL_STATUS_SET = new Set<string>(["queued", "delivered", "dead_letter"]);

const SUPPRESSION_REASON_SET = new Set<string>([
  "hard_bounce",
  "soft_bounce_threshold",
  "complaint",
  "unsubscribe",
  "manual_block",
]);

let sharedService = new BrandedEmailEdgeService();

export function getEmailEdgeService(): BrandedEmailEdgeService {
  return sharedService;
}

export function resetEmailEdgeService(service?: BrandedEmailEdgeService): BrandedEmailEdgeService {
  sharedService = service ?? new BrandedEmailEdgeService();
  return sharedService;
}

export async function handleGet(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId") ?? request.headers.get("x-tenant-id") ?? "";
    const view = url.searchParams.get("view") ?? "overview";

    if (!tenantId.trim()) {
      return jsonResponse({ error: "INVALID_INPUT", message: "tenantId is required." }, 400);
    }

    const actor = extractActorFromRequest(request, tenantId);
    return dispatchGetView(actor, tenantId, view, url.searchParams);
  } catch (error: unknown) {
    return handleErrorResponse(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  try {
    const rawBody: unknown = await request.json();
    if (!isRecord(rawBody)) {
      return jsonResponse({ error: "INVALID_INPUT", message: "JSON object body required." }, 400);
    }

    const action = readString(rawBody, "action");
    const tenantId = readString(rawBody, "tenantId") || request.headers.get("x-tenant-id") || "";
    if (!tenantId.trim()) {
      return jsonResponse({ error: "INVALID_INPUT", message: "tenantId is required." }, 400);
    }

    const actor = extractActorFromRequest(request, tenantId);
    return dispatchPostAction(actor, tenantId, action, rawBody);
  } catch (error: unknown) {
    return handleErrorResponse(error);
  }
}

function dispatchGetView(
  actor: ActorContext,
  tenantId: string,
  view: string,
  params: URLSearchParams
): Response {
  const service = getEmailEdgeService();
  if (view === "logs") {
    const threadId = params.get("threadId") ?? undefined;
    const status = parseDeliveryStatus(params.get("status"));
    return jsonResponse({
      table: DELIVERY_LOG_TABLE,
      logs: service.listDeliveryLogs(actor, { tenantId, threadId, status }),
    });
  }
  if (view === "suppressions") {
    return jsonResponse({ suppressions: service.listSuppressions(actor, tenantId) });
  }
  if (view === "spool") {
    const status = parseSpoolStatus(params.get("status"));
    return jsonResponse({ spool: service.listSpoolEntries(actor, tenantId, status) });
  }
  if (view === "events") {
    return jsonResponse({
      cloudEventType: CLOUDEVENT_TYPE,
      events: service.listCloudEvents(actor, tenantId),
    });
  }
  if (view === "sla") {
    return jsonResponse({ sla: service.getSlaMetrics(actor, tenantId) });
  }
  return buildOverviewResponse(actor, tenantId);
}

function buildOverviewResponse(actor: ActorContext, tenantId: string): Response {
  const service = getEmailEdgeService();
  return jsonResponse({
    feature: FEATURE_ID,
    ownership: OWNERSHIP_CODE,
    contract: CONTRACT_ID,
    tier: ADAPTER_TIER,
    owner: OWNER_RING,
    route: API_ROUTE_PATH,
    table: DELIVERY_LOG_TABLE,
    cloudEventType: CLOUDEVENT_TYPE,
    sla: service.getSlaMetrics(actor, tenantId),
    deliveryLogCount: service.listDeliveryLogs(actor, { tenantId }).length,
    suppressionCount: service.listSuppressions(actor, tenantId).length,
    queuedSpoolCount: service.listSpoolEntries(actor, tenantId, "queued").length,
    cloudEventCount: service.listCloudEvents(actor, tenantId).length,
  });
}

function dispatchPostAction(
  actor: ActorContext,
  tenantId: string,
  action: string,
  body: Record<string, unknown>
): Response {
  if (action === "dispatch") {
    return executeDispatchAction(actor, tenantId, body);
  }
  if (action === "inbound_reply") {
    return executeInboundReplyAction(actor, tenantId, body);
  }
  if (action === "record_bounce") {
    return executeRecordBounceAction(actor, tenantId, body);
  }
  if (action === "drain_spool") {
    return executeDrainSpoolAction(actor, tenantId);
  }
  if (action === "configure_policy") {
    return executeConfigurePolicyAction(actor, tenantId, body);
  }
  return jsonResponse(
    { error: "INVALID_INPUT", message: `Unsupported action: ${action || "(empty)"}.` },
    400
  );
}

function executeDispatchAction(
  actor: ActorContext,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = getEmailEdgeService().dispatchEmail(actor, {
    tenantId,
    threadId: readString(body, "threadId"),
    toAddress: readString(body, "toAddress"),
    subject: readString(body, "subject"),
    bodyText: readString(body, "bodyText"),
    requireTls: readOptionalBoolean(body, "requireTls"),
    targetMxHost: readOptionalString(body, "targetMxHost"),
  });
  const status = result.spooled ? 202 : 201;
  return jsonResponse(result, status);
}

function executeInboundReplyAction(
  actor: ActorContext,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = getEmailEdgeService().ingestInboundReply(actor, {
    tenantId,
    fromAddress: readString(body, "fromAddress"),
    toAddress: readString(body, "toAddress"),
    subject: readString(body, "subject"),
    bodyText: readString(body, "bodyText"),
    externalMessageId: readOptionalString(body, "externalMessageId"),
  });
  return jsonResponse(result, 201);
}

function executeRecordBounceAction(
  actor: ActorContext,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const reason = parseSuppressionReason(readString(body, "reason"));
  if (!reason) {
    return jsonResponse({ error: "INVALID_INPUT", message: "Valid suppression reason is required." }, 400);
  }
  const result = getEmailEdgeService().recordBounceOrSuppression(actor, {
    tenantId,
    email: readString(body, "email"),
    reason,
    sourceMessageId: readOptionalString(body, "sourceMessageId"),
  });
  return jsonResponse(result, 201);
}

function executeDrainSpoolAction(actor: ActorContext, tenantId: string): Response {
  const result = getEmailEdgeService().drainSpoolQueue(actor, tenantId);
  return jsonResponse(result, 200);
}

function executeConfigurePolicyAction(
  actor: ActorContext,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const mode = parseMtaStsMode(readString(body, "mtaStsMode"));
  const mxHosts = readStringArray(body, "mxHosts");
  if (!mode || mxHosts.length === 0) {
    return jsonResponse({ error: "INVALID_INPUT", message: "mtaStsMode and mxHosts are required." }, 400);
  }
  const policy: BrandedDomainPolicy = {
    tenantId,
    domain: readString(body, "domain"),
    dkimSelector: readString(body, "dkimSelector"),
    dkimKeyId: readString(body, "dkimKeyId"),
    mtaStsMode: mode,
    mtaStsMaxAgeSeconds: readNumberOrDefault(body, "mtaStsMaxAgeSeconds", 86400),
    mxHosts,
    fromAddress: readString(body, "fromAddress"),
    fromDisplayName: readString(body, "fromDisplayName"),
  };
  const saved = getEmailEdgeService().configureDomainPolicy(actor, policy);
  return jsonResponse({ policy: saved }, 200);
}

function extractActorFromRequest(request: Request, fallbackTenantId: string): ActorContext {
  const headerTenant = request.headers.get("x-tenant-id") ?? fallbackTenantId;
  const actorId = request.headers.get("x-actor-id") ?? "system-edge-caller";
  const rolesHeader = request.headers.get("x-actor-roles") ?? "member";
  const roles = rolesHeader
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const permsHeader = request.headers.get("x-actor-permissions");
  const permissions = permsHeader ? parsePermissions(permsHeader) : ALL_PERMISSIONS;

  return {
    tenantId: headerTenant,
    actorId,
    roles,
    permissions,
  };
}

function parsePermissions(headerValue: string): readonly EmailPermission[] {
  const allowed = new Set<string>(ALL_PERMISSIONS);
  const parsed: EmailPermission[] = [];
  for (const raw of headerValue.split(",")) {
    const trimmed = raw.trim();
    if (allowed.has(trimmed)) {
      const matched = ALL_PERMISSIONS.find((item) => item === trimmed);
      if (matched) {
        parsed.push(matched);
      }
    }
  }
  return parsed;
}

function parseDeliveryStatus(value: string | null): DeliveryStatus | undefined {
  if (!value || !DELIVERY_STATUS_SET.has(value)) {
    return undefined;
  }
  const statuses: readonly DeliveryStatus[] = [
    "dispatched",
    "spooled",
    "dead_letter",
    "suppressed",
    "bounced",
    "correlated",
  ];
  return statuses.find((item) => item === value);
}

function parseSpoolStatus(value: string | null): SpoolEntryStatus | undefined {
  if (!value || !SPOOL_STATUS_SET.has(value)) {
    return undefined;
  }
  const statuses: readonly SpoolEntryStatus[] = ["queued", "delivered", "dead_letter"];
  return statuses.find((item) => item === value);
}

function parseSuppressionReason(value: string): SuppressionReason | null {
  if (!SUPPRESSION_REASON_SET.has(value)) {
    return null;
  }
  const reasons: readonly SuppressionReason[] = [
    "hard_bounce",
    "soft_bounce_threshold",
    "complaint",
    "unsubscribe",
    "manual_block",
  ];
  return reasons.find((item) => item === value) ?? null;
}

function parseMtaStsMode(value: string): MtaStsMode | null {
  if (value === "enforce" || value === "testing") {
    return value;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function readNumberOrDefault(record: Record<string, unknown>, key: string, fallback: number): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readStringArray(record: Record<string, unknown>, key: string): readonly string[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function handleErrorResponse(error: unknown): Response {
  if (error instanceof EmailServiceError) {
    return jsonResponse({ error: error.code, message: error.message }, error.statusCode);
  }
  const message = error instanceof Error ? error.message : "Unexpected internal error.";
  return jsonResponse({ error: "INTERNAL_ERROR", message }, 500);
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}
