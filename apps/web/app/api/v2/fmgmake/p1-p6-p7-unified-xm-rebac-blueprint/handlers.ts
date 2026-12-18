import {
  HIPAA_ENFORCEMENT_MODES,
  type HipaaEnforcementMode,
  PARTNER_CODES,
  PARTNER_HEALTH_STATUSES,
  PLATFORM_CODES,
  type PartnerHealthStatus,
  type PartnerRepoCode,
  type PlatformCode,
  REBAC_RELATIONS,
  type RebacRelation,
  type UnifiedXmRebacBlueprintService,
  createUnifiedXmRebacBlueprintService,
} from "../../../../../../../core/unified-xm-rebac-blueprint";

let defaultService: UnifiedXmRebacBlueprintService | null = null;

export function getDefaultBlueprintService(): UnifiedXmRebacBlueprintService {
  if (!defaultService) {
    defaultService = createUnifiedXmRebacBlueprintService();
  }
  return defaultService;
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

function isPartnerCode(value: unknown): value is PartnerRepoCode {
  return typeof value === "string" && (PARTNER_CODES as readonly string[]).includes(value);
}

function isPlatformCode(value: unknown): value is PlatformCode {
  return typeof value === "string" && (PLATFORM_CODES as readonly string[]).includes(value);
}

function isHealthStatus(value: unknown): value is PartnerHealthStatus {
  return typeof value === "string" && (PARTNER_HEALTH_STATUSES as readonly string[]).includes(value);
}

function isRebacRelation(value: unknown): value is RebacRelation {
  return typeof value === "string" && (REBAC_RELATIONS as readonly string[]).includes(value);
}

function isHipaaMode(value: unknown): value is HipaaEnforcementMode {
  return typeof value === "string" && (HIPAA_ENFORCEMENT_MODES as readonly string[]).includes(value);
}

function parsePartnerList(value: unknown): readonly PartnerRepoCode[] | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const partners: PartnerRepoCode[] = [];
  for (const item of value) {
    if (!isPartnerCode(item)) {
      return null;
    }
    partners.push(item);
  }
  return partners;
}

function parseStringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      result.push(item.trim());
    }
  }
  return result;
}

function handleRegisterGrant(
  body: Record<string, unknown>,
  service: UnifiedXmRebacBlueprintService
): Response {
  const tenantId = readString(body, "tenantId");
  const actorId = readString(body, "actorId");
  const resourceType = readString(body, "resourceType");
  const relation = body.relation;

  if (!tenantId || !actorId || !resourceType || !isRebacRelation(relation)) {
    return jsonResponse({ ok: false, error: "Invalid register_rebac_grant payload" }, 400);
  }

  const grant = service.registerRebacGrant({
    tenantId,
    actorId,
    relation,
    resourceType,
    hipaaAuthorized: Boolean(body.hipaaAuthorized),
    grantedAt: readString(body, "grantedAt"),
  });

  return jsonResponse({ ok: true, action: "register_rebac_grant", grant }, 200);
}

function handleSetPartnerHealth(
  body: Record<string, unknown>,
  service: UnifiedXmRebacBlueprintService
): Response {
  const tenantId = readString(body, "tenantId");
  const partner = body.partner;
  const status = body.status;

  if (!tenantId || !isPartnerCode(partner) || !isHealthStatus(status)) {
    return jsonResponse({ ok: false, error: "Invalid set_partner_health payload" }, 400);
  }

  const record = service.setPartnerHealth(
    tenantId,
    partner,
    status,
    readString(body, "reason"),
    readString(body, "updatedAt")
  );

  return jsonResponse({ ok: true, action: "set_partner_health", record }, 200);
}

function handleEmitXmEvent(body: Record<string, unknown>, service: UnifiedXmRebacBlueprintService): Response {
  const tenantId = readString(body, "tenantId");
  const actorId = readString(body, "actorId");
  const resourceType = readString(body, "resourceType");
  const eventType = readString(body, "eventType");
  const relation = body.relation;
  const platform = body.platform;
  const payload = body.payload;
  const targetPartners = parsePartnerList(body.targetPartners);

  if (
    !tenantId ||
    !actorId ||
    !resourceType ||
    !eventType ||
    !isRebacRelation(relation) ||
    !isPlatformCode(platform) ||
    !isRecord(payload) ||
    targetPartners === null
  ) {
    return jsonResponse({ ok: false, error: "Invalid emit_xm_event payload" }, 400);
  }

  const hipaaMode = isHipaaMode(body.hipaaMode) ? body.hipaaMode : undefined;

  try {
    const result = service.emitXmEvent({
      tenantId,
      actorId,
      relation,
      resourceType,
      eventType,
      platform,
      targetPartners,
      subject: readString(body, "subject"),
      source: readString(body, "source"),
      payload,
      hipaaMode,
      extraPhiFields: parseStringList(body.extraPhiFields),
      occurredAt: readString(body, "occurredAt"),
    });

    const httpStatus = result.allowed ? 200 : 403;
    return jsonResponse({ ok: result.allowed, action: "emit_xm_event", result }, httpStatus);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to emit XM event";
    return jsonResponse({ ok: false, error: message }, 400);
  }
}

function handleDrainOutbox(body: Record<string, unknown>, service: UnifiedXmRebacBlueprintService): Response {
  const tenantId = readString(body, "tenantId");
  if (!tenantId) {
    return jsonResponse({ ok: false, error: "tenantId is required for drain_outbox" }, 400);
  }

  const rawPartner = body.partner;
  if (rawPartner !== undefined && !isPartnerCode(rawPartner)) {
    return jsonResponse({ ok: false, error: "Invalid partner code" }, 400);
  }

  const result = service.drainOutbox(tenantId, isPartnerCode(rawPartner) ? rawPartner : undefined);
  return jsonResponse({ ok: true, action: "drain_outbox", result }, 200);
}

export async function handleGet(
  request: Request,
  service: UnifiedXmRebacBlueprintService = getDefaultBlueprintService()
): Promise<Response> {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId")?.trim();
  if (!tenantId) {
    return jsonResponse({ ok: false, error: "Query parameter tenantId is required" }, 400);
  }

  const rawPartner = url.searchParams.get("partner");
  if (rawPartner !== null && !isPartnerCode(rawPartner)) {
    return jsonResponse({ ok: false, error: "Invalid partner filter parameter" }, 400);
  }

  const status = service.getTenantSyncStatus(tenantId, isPartnerCode(rawPartner) ? rawPartner : undefined);
  return jsonResponse({ ok: true, status }, 200);
}

export async function handlePost(
  request: Request,
  service: UnifiedXmRebacBlueprintService = getDefaultBlueprintService()
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON request body" }, 400);
  }

  if (!isRecord(rawBody)) {
    return jsonResponse({ ok: false, error: "Request body must be a JSON object" }, 400);
  }

  const action = readString(rawBody, "action");
  if (action === "register_rebac_grant") {
    return handleRegisterGrant(rawBody, service);
  }
  if (action === "set_partner_health") {
    return handleSetPartnerHealth(rawBody, service);
  }
  if (action === "emit_xm_event") {
    return handleEmitXmEvent(rawBody, service);
  }
  if (action === "drain_outbox") {
    return handleDrainOutbox(rawBody, service);
  }

  return jsonResponse({ ok: false, error: "Unsupported or missing action" }, 400);
}
