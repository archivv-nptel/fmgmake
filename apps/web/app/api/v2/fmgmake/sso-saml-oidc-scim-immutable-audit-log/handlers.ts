import {
  type ActorContext,
  type EnterpriseSsoService,
  type IdpAssertionEvaluationRequest,
  type IdpConfig,
  type IdpHealthStatus,
  type OidcIdpConfig,
  type SamlIdpConfig,
  type ScimGroupResource,
  type ScimSyncRequest,
  type ScimUserResource,
  createEnterpriseSsoService,
} from "../../../../../../../enterprise/sso/index";

let defaultService: EnterpriseSsoService = createEnterpriseSsoService();

export function getDefaultEnterpriseSsoService(): EnterpriseSsoService {
  return defaultService;
}

export function resetDefaultEnterpriseSsoService(): void {
  defaultService = createEnterpriseSsoService();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringArray(record: Record<string, unknown>, key: string): readonly string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: string[] = [];
  for (const element of value) {
    if (typeof element !== "string") {
      return undefined;
    }
    items.push(element);
  }
  return items;
}

function parseActorContext(body: Record<string, unknown>): ActorContext | undefined {
  const actorRaw = body["actor"];
  if (!isRecord(actorRaw)) {
    return undefined;
  }
  const actorId = readString(actorRaw, "actorId");
  const actorTenantId = readString(actorRaw, "actorTenantId");
  const roles = readStringArray(actorRaw, "roles") ?? [];
  if (!actorId || !actorTenantId) {
    return undefined;
  }
  return { actorId, actorTenantId, roles };
}

function parseSamlConfig(raw: Record<string, unknown>): SamlIdpConfig | undefined {
  const idpId = readString(raw, "idpId");
  const tenantId = readString(raw, "tenantId");
  const displayName = readString(raw, "displayName");
  const entityId = readString(raw, "entityId");
  const ssoUrl = readString(raw, "ssoUrl");
  const x509Certificate = readString(raw, "x509Certificate");
  const nameIdFormat = readString(raw, "nameIdFormat");
  if (!idpId || !tenantId || !displayName || !entityId || !ssoUrl || !x509Certificate || !nameIdFormat) {
    return undefined;
  }
  const sloUrl = readString(raw, "sloUrl");
  const clockSkewSeconds = readNumber(raw, "clockSkewSeconds");
  return {
    protocol: "SAML_2_0",
    idpId,
    tenantId,
    displayName,
    entityId,
    ssoUrl,
    ...(sloUrl !== undefined ? { sloUrl } : {}),
    x509Certificate,
    nameIdFormat,
    ...(clockSkewSeconds !== undefined ? { clockSkewSeconds } : {}),
  };
}

function parseOidcConfig(raw: Record<string, unknown>): OidcIdpConfig | undefined {
  const idpId = readString(raw, "idpId");
  const tenantId = readString(raw, "tenantId");
  const displayName = readString(raw, "displayName");
  const issuer = readString(raw, "issuer");
  const clientId = readString(raw, "clientId");
  const authorizationEndpoint = readString(raw, "authorizationEndpoint");
  const tokenEndpoint = readString(raw, "tokenEndpoint");
  const jwksUri = readString(raw, "jwksUri");
  const scopes = readStringArray(raw, "scopes");
  if (
    !idpId ||
    !tenantId ||
    !displayName ||
    !issuer ||
    !clientId ||
    !authorizationEndpoint ||
    !tokenEndpoint ||
    !jwksUri ||
    !scopes
  ) {
    return undefined;
  }
  return {
    protocol: "OIDC",
    idpId,
    tenantId,
    displayName,
    issuer,
    clientId,
    authorizationEndpoint,
    tokenEndpoint,
    jwksUri,
    scopes,
  };
}

function parseIdpConfig(raw: unknown): IdpConfig | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const protocol = readString(raw, "protocol");
  if (protocol === "SAML_2_0") {
    return parseSamlConfig(raw);
  }
  if (protocol === "OIDC") {
    return parseOidcConfig(raw);
  }
  return undefined;
}

function parseScimUsers(raw: unknown): readonly ScimUserResource[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const users: ScimUserResource[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      return undefined;
    }
    const externalId = readString(item, "externalId");
    const userName = readString(item, "userName");
    const active = readBoolean(item, "active");
    const email = readString(item, "email");
    const roles = readStringArray(item, "roles");
    if (
      externalId === undefined ||
      userName === undefined ||
      active === undefined ||
      email === undefined ||
      roles === undefined
    ) {
      return undefined;
    }
    users.push({ externalId, userName, active, email, roles });
  }
  return users;
}

function parseScimGroups(raw: unknown): readonly ScimGroupResource[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const groups: ScimGroupResource[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      return undefined;
    }
    const externalId = readString(item, "externalId");
    const displayName = readString(item, "displayName");
    const rebacRelation = readString(item, "rebacRelation");
    const resourceNamespace = readString(item, "resourceNamespace");
    const resourceObject = readString(item, "resourceObject");
    const memberExternalIds = readStringArray(item, "memberExternalIds");
    if (
      externalId === undefined ||
      displayName === undefined ||
      rebacRelation === undefined ||
      resourceNamespace === undefined ||
      resourceObject === undefined ||
      memberExternalIds === undefined
    ) {
      return undefined;
    }
    groups.push({
      externalId,
      displayName,
      rebacRelation,
      resourceNamespace,
      resourceObject,
      memberExternalIds,
    });
  }
  return groups;
}

function parseScimSyncRequest(raw: unknown): ScimSyncRequest | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const tenantId = readString(raw, "tenantId");
  const idpId = readString(raw, "idpId");
  const batchId = readString(raw, "batchId");
  const users = parseScimUsers(raw["users"]);
  const groups = parseScimGroups(raw["groups"]);
  if (!tenantId || !idpId || !batchId || !users || !groups) {
    return undefined;
  }
  const simulatedPropagationMs = readNumber(raw, "simulatedPropagationMs");
  return {
    tenantId,
    idpId,
    batchId,
    users,
    groups,
    ...(simulatedPropagationMs !== undefined ? { simulatedPropagationMs } : {}),
  };
}

function parseHealthStatus(value: string | undefined): IdpHealthStatus | undefined {
  if (value === "HEALTHY" || value === "DEGRADED" || value === "UNAVAILABLE") {
    return value;
  }
  return undefined;
}

function parseAssertionRequest(raw: unknown): IdpAssertionEvaluationRequest | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const tenantId = readString(raw, "tenantId");
  const idpId = readString(raw, "idpId");
  const subjectId = readString(raw, "subjectId");
  const assertionId = readString(raw, "assertionId");
  const issuedAtIso = readString(raw, "issuedAtIso");
  if (!tenantId || !idpId || !subjectId || !assertionId || !issuedAtIso) {
    return undefined;
  }
  return { tenantId, idpId, subjectId, assertionId, issuedAtIso };
}

function handleRegisterIdpAction(
  service: EnterpriseSsoService,
  actor: ActorContext,
  body: Record<string, unknown>
): Response {
  const config = parseIdpConfig(body["config"]);
  if (!config) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "Missing or invalid IdP config." },
      { status: 400 }
    );
  }
  const result = service.registerIdpConfig(actor, config);
  if (!result.ok) {
    const status = result.errorCode === "TENANT_ISOLATION_VIOLATION" ? 403 : 422;
    return Response.json(result, { status });
  }
  return Response.json(result, { status: 201 });
}

function handleSetIdpHealthAction(
  service: EnterpriseSsoService,
  actor: ActorContext,
  body: Record<string, unknown>
): Response {
  const tenantId = readString(body, "tenantId");
  const idpId = readString(body, "idpId");
  const status = parseHealthStatus(readString(body, "healthStatus"));
  const reason = readString(body, "reason");
  if (!tenantId || !idpId || !status) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "Missing tenantId, idpId, or healthStatus." },
      { status: 400 }
    );
  }
  const result = service.setIdpHealthStatus(actor, tenantId, idpId, status, reason);
  if (!result.ok) {
    const code = result.errorCode === "TENANT_ISOLATION_VIOLATION" ? 403 : 404;
    return Response.json(result, { status: code });
  }
  return Response.json(result, { status: 200 });
}

function handleEvaluateAssertionAction(
  service: EnterpriseSsoService,
  actor: ActorContext,
  body: Record<string, unknown>
): Response {
  const request = parseAssertionRequest(body["assertion"]);
  if (!request) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "Missing or invalid assertion payload." },
      { status: 400 }
    );
  }
  const result = service.evaluateIdpAssertion(actor, request);
  return Response.json(result, { status: result.allowed ? 200 : 403 });
}

function handleScimSyncAction(
  service: EnterpriseSsoService,
  actor: ActorContext,
  body: Record<string, unknown>
): Response {
  const request = parseScimSyncRequest(body["sync"]);
  if (!request) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "Missing or invalid SCIM sync payload." },
      { status: 400 }
    );
  }
  const result = service.syncScimToRebac(actor, request);
  if (!result.ok) {
    const status = result.errorCode === "TENANT_ISOLATION_VIOLATION" ? 403 : 422;
    return Response.json(result, { status });
  }
  return Response.json(result, { status: 200 });
}

function handleVerifyAuditAction(
  service: EnterpriseSsoService,
  actor: ActorContext,
  body: Record<string, unknown>
): Response {
  const tenantId = readString(body, "tenantId");
  if (!tenantId) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "Missing tenantId." },
      { status: 400 }
    );
  }
  const result = service.verifyAuditLogChain(actor, tenantId);
  return Response.json(result, { status: result.valid ? 200 : 409 });
}

export async function handleGetRequest(
  request: Request,
  service: EnterpriseSsoService = defaultService
): Promise<Response> {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") ?? undefined;
  const snapshot = service.getStatusSnapshot(tenantId);
  return Response.json({ ok: true, ...snapshot }, { status: 200 });
}

export async function handlePostRequest(
  request: Request,
  service: EnterpriseSsoService = defaultService
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { ok: false, errorCode: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  if (!isRecord(rawBody)) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "JSON body must be an object." },
      { status: 400 }
    );
  }

  const action = readString(rawBody, "action");
  const actor = parseActorContext(rawBody);
  if (!action || !actor) {
    return Response.json(
      { ok: false, errorCode: "INVALID_PAYLOAD", message: "Missing action or actor context." },
      { status: 400 }
    );
  }

  if (action === "register_idp") {
    return handleRegisterIdpAction(service, actor, rawBody);
  }
  if (action === "set_idp_health") {
    return handleSetIdpHealthAction(service, actor, rawBody);
  }
  if (action === "evaluate_assertion") {
    return handleEvaluateAssertionAction(service, actor, rawBody);
  }
  if (action === "scim_sync") {
    return handleScimSyncAction(service, actor, rawBody);
  }
  if (action === "verify_audit") {
    return handleVerifyAuditAction(service, actor, rawBody);
  }

  return Response.json(
    { ok: false, errorCode: "UNKNOWN_ACTION", message: `Unsupported action "${action}".` },
    { status: 400 }
  );
}
