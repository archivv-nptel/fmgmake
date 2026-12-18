import type {
  BillingPlanTier,
  DelegatedAdminRole,
  DelegatedScope,
  SubOrgStatus,
  SubOrgUsageUpdate,
  WhiteLabelBranding,
  WhiteLabelBrandingUpdate,
} from "../../../../../../../core/agency-suborg-console";
import {
  AgencySubOrgConsoleService,
  ConsoleError,
  CrossTenantAccessError,
  UnauthorizedError,
  ValidationError,
} from "../../../../../../../core/agency-suborg-console";

let defaultService = new AgencySubOrgConsoleService();

export function getDefaultAgencySubOrgConsoleService(): AgencySubOrgConsoleService {
  return defaultService;
}

export function resetDefaultAgencySubOrgConsoleService(): void {
  defaultService = new AgencySubOrgConsoleService();
}

function jsonResponse(payload: unknown, status: number): Response {
  return Response.json(payload, { status });
}

function errorResponse(error: unknown): Response {
  if (error instanceof ConsoleError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireTenantId(request: Request): string {
  const header = request.headers.get("x-tenant-id");
  if (header === null || header.trim().length === 0) {
    throw new UnauthorizedError("Missing required x-tenant-id header");
  }
  return header.trim();
}

function assertMatchingTenant(tenantId: string, candidate: string | null | undefined): void {
  if (candidate !== undefined && candidate !== null && candidate.trim().length > 0) {
    if (candidate.trim() !== tenantId) {
      throw new CrossTenantAccessError(
        "Cross-tenant access denied: agencyTenantId does not match x-tenant-id"
      );
    }
  }
}

function readRequiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalString(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`);
  }
  return value.trim();
}

function readOptionalNumber(record: Record<string, unknown>, field: string): number | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ValidationError(`${field} must be a finite number`);
  }
  return value;
}

function parseSubOrgStatus(value: unknown): SubOrgStatus {
  switch (value) {
    case "active":
    case "suspended":
    case "onboarding":
      return value;
    default:
      throw new ValidationError("status must be one of: active, suspended, onboarding");
  }
}

function parsePlanTier(value: unknown): BillingPlanTier {
  switch (value) {
    case "starter":
    case "growth":
    case "enterprise":
      return value;
    default:
      throw new ValidationError("planTier must be one of: starter, growth, enterprise");
  }
}

function parseDelegatedRole(value: unknown): DelegatedAdminRole {
  switch (value) {
    case "suborg_owner":
    case "suborg_admin":
    case "suborg_analyst":
    case "suborg_billing_viewer":
      return value;
    default:
      throw new ValidationError(
        "role must be one of: suborg_owner, suborg_admin, suborg_analyst, suborg_billing_viewer"
      );
  }
}

function parseDelegatedScope(value: unknown): DelegatedScope {
  switch (value) {
    case "branding:write":
    case "context:switch":
    case "billing:read":
    case "responses:read":
    case "members:manage":
      return value;
    default:
      throw new ValidationError(`Invalid delegated scope: ${String(value)}`);
  }
}

function readOptionalScopes(record: Record<string, unknown>, field: string): DelegatedScope[] | undefined {
  const value = record[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`${field} must be an array of delegated scopes`);
  }
  return value.map((item) => parseDelegatedScope(item));
}

function readBranding(record: Record<string, unknown>): WhiteLabelBranding {
  const raw = record.branding;
  if (!isRecord(raw)) {
    throw new ValidationError("branding must be an object");
  }
  return {
    brandName: readRequiredString(raw, "brandName"),
    logoUrl: readRequiredString(raw, "logoUrl"),
    primaryColor: readRequiredString(raw, "primaryColor"),
    customDomain: readRequiredString(raw, "customDomain"),
  };
}

function readBrandingPatch(record: Record<string, unknown>): WhiteLabelBrandingUpdate {
  const raw = record.branding;
  if (!isRecord(raw)) {
    throw new ValidationError("branding must be an object");
  }
  return {
    brandName: readOptionalString(raw, "brandName"),
    logoUrl: readOptionalString(raw, "logoUrl"),
    primaryColor: readOptionalString(raw, "primaryColor"),
    customDomain: readOptionalString(raw, "customDomain"),
  };
}

function readUsageUpdate(raw: unknown): SubOrgUsageUpdate {
  if (!isRecord(raw)) {
    throw new ValidationError("r20Usage must be an object");
  }
  const planTier = raw.planTier !== undefined ? parsePlanTier(raw.planTier) : undefined;
  return {
    seatsAllocated: readOptionalNumber(raw, "seatsAllocated"),
    seatsUsed: readOptionalNumber(raw, "seatsUsed"),
    monthlyResponseVolume: readOptionalNumber(raw, "monthlyResponseVolume"),
    monthlyResponseLimit: readOptionalNumber(raw, "monthlyResponseLimit"),
    monthlyRateCents: readOptionalNumber(raw, "monthlyRateCents"),
    planTier,
  };
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ValidationError("Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  return parsed;
}

function handleGetView(service: AgencySubOrgConsoleService, tenantId: string, url: URL): Response {
  const view = url.searchParams.get("view") ?? "overview";
  const subOrgId = url.searchParams.get("subOrgId") ?? undefined;
  const principalId = url.searchParams.get("principalId") ?? undefined;
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit !== null ? Number.parseInt(rawLimit, 10) : undefined;

  switch (view) {
    case "overview":
      return jsonResponse(service.getConsoleOverview(tenantId), 200);
    case "suborgs":
      return jsonResponse({ agencyTenantId: tenantId, subOrgs: service.listSubOrgs(tenantId) }, 200);
    case "grants":
      return jsonResponse(
        {
          agencyTenantId: tenantId,
          grants: service.listDelegatedGrants(tenantId, { subOrgId, principalId }),
        },
        200
      );
    case "billing":
      return jsonResponse(
        { agencyTenantId: tenantId, billingRollup: service.getBillingRollup(tenantId) },
        200
      );
    case "audit":
      return jsonResponse(
        {
          agencyTenantId: tenantId,
          auditLog: service.listContextAuditLog(tenantId, { subOrgId, limit }),
        },
        200
      );
    default:
      throw new ValidationError(`Unsupported view parameter: ${view}`);
  }
}

function handleCreateSubOrg(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const status = body.status !== undefined ? parseSubOrgStatus(body.status) : undefined;
  const r20Usage = body.r20Usage !== undefined ? readUsageUpdate(body.r20Usage) : undefined;
  const subOrg = service.createSubOrg(tenantId, {
    clientName: readRequiredString(body, "clientName"),
    slug: readOptionalString(body, "slug"),
    status,
    branding: readBranding(body),
    r20Usage,
  });
  return jsonResponse({ subOrg }, 201);
}

function handleUpdateBranding(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const subOrgId = readRequiredString(body, "subOrgId");
  const subOrg = service.updateSubOrgBranding(tenantId, subOrgId, readBrandingPatch(body));
  return jsonResponse({ subOrg }, 200);
}

function handleUpdateStatus(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const subOrgId = readRequiredString(body, "subOrgId");
  const status = parseSubOrgStatus(body.status);
  const subOrg = service.updateSubOrgStatus(tenantId, subOrgId, status);
  return jsonResponse({ subOrg }, 200);
}

function handleUpdateUsage(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const subOrgId = readRequiredString(body, "subOrgId");
  const subOrg = service.updateSubOrgUsage(tenantId, subOrgId, readUsageUpdate(body.r20Usage));
  return jsonResponse({ subOrg }, 200);
}

function handleGrantAdmin(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const grant = service.grantDelegatedAdmin(tenantId, {
    subOrgId: readRequiredString(body, "subOrgId"),
    principalId: readRequiredString(body, "principalId"),
    role: parseDelegatedRole(body.role),
    scopes: readOptionalScopes(body, "scopes"),
    grantedBy: readRequiredString(body, "grantedBy"),
    expiresAt: readOptionalString(body, "expiresAt") ?? null,
  });
  return jsonResponse({ grant }, 201);
}

function handleRevokeGrant(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const grantId = readRequiredString(body, "grantId");
  const grant = service.revokeDelegatedAdmin(tenantId, grantId);
  return jsonResponse({ grant }, 200);
}

function handleSwitchContext(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const contextToken = service.switchClientContext(tenantId, {
    subOrgId: readRequiredString(body, "subOrgId"),
    principalId: readRequiredString(body, "principalId"),
    reason: readRequiredString(body, "reason"),
    ttlSeconds: readOptionalNumber(body, "ttlSeconds"),
  });
  return jsonResponse({ contextToken }, 201);
}

function handleVerifyContext(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const requiredScope =
    body.requiredScope !== undefined ? parseDelegatedScope(body.requiredScope) : undefined;
  const verification = service.verifyContextAccess(tenantId, {
    token: readRequiredString(body, "token"),
    requestedSubOrgId: readRequiredString(body, "requestedSubOrgId"),
    requiredScope,
  });
  return jsonResponse({ verification }, 200);
}

function handleRevokeContext(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const tokenId = readRequiredString(body, "tokenId");
  const contextToken = service.revokeContextToken(tenantId, tokenId);
  return jsonResponse({ contextToken }, 200);
}

function dispatchPostAction(
  service: AgencySubOrgConsoleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const action = readRequiredString(body, "action");
  switch (action) {
    case "create_suborg":
      return handleCreateSubOrg(service, tenantId, body);
    case "update_branding":
      return handleUpdateBranding(service, tenantId, body);
    case "update_status":
      return handleUpdateStatus(service, tenantId, body);
    case "update_usage":
      return handleUpdateUsage(service, tenantId, body);
    case "grant_admin":
      return handleGrantAdmin(service, tenantId, body);
    case "revoke_grant":
      return handleRevokeGrant(service, tenantId, body);
    case "switch_context":
      return handleSwitchContext(service, tenantId, body);
    case "verify_context":
      return handleVerifyContext(service, tenantId, body);
    case "revoke_context":
      return handleRevokeContext(service, tenantId, body);
    default:
      throw new ValidationError(`Unknown action: ${action}`);
  }
}

export async function handleGet(
  request: Request,
  service: AgencySubOrgConsoleService = defaultService
): Promise<Response> {
  try {
    const tenantId = requireTenantId(request);
    const url = new URL(request.url);
    assertMatchingTenant(tenantId, url.searchParams.get("agencyTenantId"));
    return handleGetView(service, tenantId, url);
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: AgencySubOrgConsoleService = defaultService
): Promise<Response> {
  try {
    const tenantId = requireTenantId(request);
    const body = await parseJsonBody(request);
    assertMatchingTenant(tenantId, readOptionalString(body, "agencyTenantId"));
    return dispatchPostAction(service, tenantId, body);
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
