import type {
  AgencyBillingRollup,
  AgencyConsoleOverview,
  BillingPlanTier,
  ContextSwitchAuditEntry,
  ContextSwitchInput,
  ContextSwitchToken,
  ContextVerificationInput,
  ContextVerificationResult,
  CreateDelegatedGrantInput,
  CreateSubOrgInput,
  DelegatedAdminGrant,
  DelegatedAdminRole,
  DelegatedScope,
  SubOrgBillingLine,
  SubOrgBillingUsage,
  SubOrgRecord,
  SubOrgStatus,
  SubOrgUsageUpdate,
  WhiteLabelBranding,
  WhiteLabelBrandingUpdate,
} from "./types";
import {
  ConflictError,
  CrossTenantAccessError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "./types";

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DEFAULT_TTL_SECONDS = 900;
const MAX_TTL_SECONDS = 3600;
const MIN_TTL_SECONDS = 60;

export const DEFAULT_ROLE_SCOPES: Readonly<Record<DelegatedAdminRole, readonly DelegatedScope[]>> = {
  suborg_owner: ["branding:write", "context:switch", "billing:read", "responses:read", "members:manage"],
  suborg_admin: ["branding:write", "context:switch", "billing:read", "responses:read"],
  suborg_analyst: ["context:switch", "responses:read"],
  suborg_billing_viewer: ["billing:read"],
};

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function fnv1a64Hex(input: string): string {
  const high = fnv1aHex(`r22-hi:${input}`);
  const low = fnv1aHex(`r22-lo:${input}:v1`);
  return `${high}${low}`;
}

function assertNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function normalizeSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length === 0) {
    throw new ValidationError("slug must contain alphanumeric characters");
  }
  return slug;
}

function validateLogoUrl(logoUrl: string): string {
  const trimmed = assertNonEmpty(logoUrl, "branding.logoUrl");
  if (!trimmed.startsWith("https://")) {
    throw new ValidationError("branding.logoUrl must start with https://");
  }
  return trimmed;
}

function validatePrimaryColor(primaryColor: string): string {
  const trimmed = assertNonEmpty(primaryColor, "branding.primaryColor");
  if (!HEX_COLOR_PATTERN.test(trimmed)) {
    throw new ValidationError("branding.primaryColor must be a 6-digit hex color (#RRGGBB)");
  }
  return trimmed.toUpperCase();
}

function validateCustomDomain(customDomain: string): string {
  const normalized = assertNonEmpty(customDomain, "branding.customDomain").toLowerCase();
  if (!DOMAIN_PATTERN.test(normalized)) {
    throw new ValidationError("branding.customDomain must be a valid domain name");
  }
  return normalized;
}

function validateBranding(branding: WhiteLabelBranding): WhiteLabelBranding {
  return {
    brandName: assertNonEmpty(branding.brandName, "branding.brandName"),
    logoUrl: validateLogoUrl(branding.logoUrl),
    primaryColor: validatePrimaryColor(branding.primaryColor),
    customDomain: validateCustomDomain(branding.customDomain),
  };
}

function assertNonNegativeInteger(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new ValidationError(`${fieldName} must be a non-negative integer`);
  }
  return value;
}

function buildUsage(base: SubOrgBillingUsage, patch?: SubOrgUsageUpdate): SubOrgBillingUsage {
  const seatsAllocated =
    patch?.seatsAllocated !== undefined
      ? assertNonNegativeInteger(patch.seatsAllocated, "r20Usage.seatsAllocated")
      : base.seatsAllocated;
  const seatsUsed =
    patch?.seatsUsed !== undefined
      ? assertNonNegativeInteger(patch.seatsUsed, "r20Usage.seatsUsed")
      : base.seatsUsed;
  const monthlyResponseVolume =
    patch?.monthlyResponseVolume !== undefined
      ? assertNonNegativeInteger(patch.monthlyResponseVolume, "r20Usage.monthlyResponseVolume")
      : base.monthlyResponseVolume;
  const monthlyResponseLimit =
    patch?.monthlyResponseLimit !== undefined
      ? assertNonNegativeInteger(patch.monthlyResponseLimit, "r20Usage.monthlyResponseLimit")
      : base.monthlyResponseLimit;
  const monthlyRateCents =
    patch?.monthlyRateCents !== undefined
      ? assertNonNegativeInteger(patch.monthlyRateCents, "r20Usage.monthlyRateCents")
      : base.monthlyRateCents;
  const planTier: BillingPlanTier = patch?.planTier ?? base.planTier;

  if (seatsUsed > seatsAllocated) {
    throw new ValidationError("r20Usage.seatsUsed cannot exceed r20Usage.seatsAllocated");
  }

  return {
    seatsAllocated,
    seatsUsed,
    monthlyResponseVolume,
    monthlyResponseLimit,
    planTier,
    monthlyRateCents,
  };
}

function defaultUsage(): SubOrgBillingUsage {
  return {
    seatsAllocated: 5,
    seatsUsed: 0,
    monthlyResponseVolume: 0,
    monthlyResponseLimit: 10000,
    planTier: "starter",
    monthlyRateCents: 0,
  };
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000) / 100;
}

function deduplicateScopes(scopes: readonly DelegatedScope[]): DelegatedScope[] {
  const seen = new Set<DelegatedScope>();
  const unique: DelegatedScope[] = [];
  for (const scope of scopes) {
    if (!seen.has(scope)) {
      seen.add(scope);
      unique.push(scope);
    }
  }
  return unique.toSorted((left, right) => left.localeCompare(right));
}

function parseIsoTimestamp(value: string, fieldName: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new ValidationError(`${fieldName} must be a valid ISO-8601 timestamp`);
  }
  return parsed;
}

export interface AgencySubOrgConsoleOptions {
  readonly now?: () => Date;
  readonly signingSecret?: string;
}

export class AgencySubOrgConsoleService {
  private readonly nowProvider: () => Date;
  private readonly signingSecret: string;
  private readonly subOrgs = new Map<string, SubOrgRecord>();
  private readonly grants = new Map<string, DelegatedAdminGrant>();
  private readonly tokensById = new Map<string, ContextSwitchToken>();
  private readonly tokensByValue = new Map<string, ContextSwitchToken>();
  private readonly auditEntries: ContextSwitchAuditEntry[] = [];
  private sequence = 0;

  constructor(options?: AgencySubOrgConsoleOptions) {
    this.nowProvider = options?.now ?? (() => new Date());
    this.signingSecret = options?.signingSecret ?? "r22-f69-agency-rls-signing-key";
  }

  createSubOrg(agencyTenantId: string, input: CreateSubOrgInput): SubOrgRecord {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const clientName = assertNonEmpty(input.clientName, "clientName");
    const slug = normalizeSlug(input.slug ?? clientName);
    const branding = validateBranding(input.branding);
    const r20Usage = buildUsage(defaultUsage(), input.r20Usage);
    const status: SubOrgStatus = input.status ?? "active";

    this.assertUniqueSlugAndDomain(tenantId, slug, branding.customDomain, null);

    const timestamp = this.nowProvider().toISOString();
    const subOrgId = this.nextId("suborg", `${tenantId}:${slug}`);
    const record: SubOrgRecord = {
      subOrgId,
      agencyTenantId: tenantId,
      clientName,
      slug,
      status,
      branding,
      r20Usage,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.subOrgs.set(subOrgId, record);
    return record;
  }

  listSubOrgs(agencyTenantId: string): SubOrgRecord[] {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const matches: SubOrgRecord[] = [];
    for (const record of this.subOrgs.values()) {
      if (record.agencyTenantId === tenantId) {
        matches.push(record);
      }
    }
    return matches.toSorted((left, right) => left.clientName.localeCompare(right.clientName));
  }

  getSubOrg(agencyTenantId: string, subOrgId: string): SubOrgRecord {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const id = assertNonEmpty(subOrgId, "subOrgId");
    const record = this.subOrgs.get(id);
    if (record === undefined) {
      throw new NotFoundError(`Sub-organization not found: ${id}`);
    }
    if (record.agencyTenantId !== tenantId) {
      throw new CrossTenantAccessError("Cannot access sub-organization owned by another agency");
    }
    return record;
  }

  updateSubOrgBranding(
    agencyTenantId: string,
    subOrgId: string,
    patch: WhiteLabelBrandingUpdate
  ): SubOrgRecord {
    const existing = this.getSubOrg(agencyTenantId, subOrgId);
    const merged: WhiteLabelBranding = validateBranding({
      brandName: patch.brandName ?? existing.branding.brandName,
      logoUrl: patch.logoUrl ?? existing.branding.logoUrl,
      primaryColor: patch.primaryColor ?? existing.branding.primaryColor,
      customDomain: patch.customDomain ?? existing.branding.customDomain,
    });
    this.assertUniqueSlugAndDomain(
      existing.agencyTenantId,
      existing.slug,
      merged.customDomain,
      existing.subOrgId
    );
    const updated: SubOrgRecord = {
      ...existing,
      branding: merged,
      updatedAt: this.nowProvider().toISOString(),
    };
    this.subOrgs.set(existing.subOrgId, updated);
    return updated;
  }

  updateSubOrgStatus(agencyTenantId: string, subOrgId: string, status: SubOrgStatus): SubOrgRecord {
    const existing = this.getSubOrg(agencyTenantId, subOrgId);
    const updated: SubOrgRecord = {
      ...existing,
      status,
      updatedAt: this.nowProvider().toISOString(),
    };
    this.subOrgs.set(existing.subOrgId, updated);
    return updated;
  }

  updateSubOrgUsage(agencyTenantId: string, subOrgId: string, patch: SubOrgUsageUpdate): SubOrgRecord {
    const existing = this.getSubOrg(agencyTenantId, subOrgId);
    const updated: SubOrgRecord = {
      ...existing,
      r20Usage: buildUsage(existing.r20Usage, patch),
      updatedAt: this.nowProvider().toISOString(),
    };
    this.subOrgs.set(existing.subOrgId, updated);
    return updated;
  }

  grantDelegatedAdmin(agencyTenantId: string, input: CreateDelegatedGrantInput): DelegatedAdminGrant {
    const subOrg = this.getSubOrg(agencyTenantId, input.subOrgId);
    const principalId = assertNonEmpty(input.principalId, "principalId");
    const grantedBy = assertNonEmpty(input.grantedBy, "grantedBy");
    const rawScopes = input.scopes ?? DEFAULT_ROLE_SCOPES[input.role];
    const scopes = deduplicateScopes(rawScopes);
    if (scopes.length === 0) {
      throw new ValidationError("Delegated admin grant must include at least one scope");
    }

    const now = this.nowProvider();
    let expiresAt: string | null = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      const expiresMs = parseIsoTimestamp(input.expiresAt, "expiresAt");
      if (expiresMs <= now.getTime()) {
        throw new ValidationError("expiresAt must be in the future");
      }
      expiresAt = new Date(expiresMs).toISOString();
    }

    const grantId = this.nextId("grant", `${subOrg.subOrgId}:${principalId}`);
    const grant: DelegatedAdminGrant = {
      grantId,
      agencyTenantId: subOrg.agencyTenantId,
      subOrgId: subOrg.subOrgId,
      principalId,
      role: input.role,
      scopes,
      grantedBy,
      grantedAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
      status: "active",
    };
    this.grants.set(grantId, grant);
    return grant;
  }

  revokeDelegatedAdmin(agencyTenantId: string, grantId: string): DelegatedAdminGrant {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const id = assertNonEmpty(grantId, "grantId");
    const existing = this.grants.get(id);
    if (existing === undefined) {
      throw new NotFoundError(`Delegated admin grant not found: ${id}`);
    }
    if (existing.agencyTenantId !== tenantId) {
      throw new CrossTenantAccessError("Cannot revoke grant owned by another agency");
    }
    const revoked: DelegatedAdminGrant = {
      ...existing,
      status: "revoked",
      revokedAt: this.nowProvider().toISOString(),
    };
    this.grants.set(id, revoked);
    return revoked;
  }

  listDelegatedGrants(
    agencyTenantId: string,
    filters?: { readonly subOrgId?: string; readonly principalId?: string }
  ): DelegatedAdminGrant[] {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const results: DelegatedAdminGrant[] = [];
    for (const grant of this.grants.values()) {
      if (grant.agencyTenantId !== tenantId) {
        continue;
      }
      if (filters?.subOrgId !== undefined && grant.subOrgId !== filters.subOrgId) {
        continue;
      }
      if (filters?.principalId !== undefined && grant.principalId !== filters.principalId) {
        continue;
      }
      results.push(grant);
    }
    return results.toSorted((left, right) => left.grantId.localeCompare(right.grantId));
  }

  switchClientContext(agencyTenantId: string, input: ContextSwitchInput): ContextSwitchToken {
    const subOrg = this.getSubOrg(agencyTenantId, input.subOrgId);
    const principalId = assertNonEmpty(input.principalId, "principalId");
    const reason = assertNonEmpty(input.reason, "reason");
    const ttlSeconds = this.validateTtl(input.ttlSeconds);
    const rlsPolicyKey = `rls:${subOrg.agencyTenantId}:${subOrg.subOrgId}`;

    if (subOrg.status === "suspended") {
      this.recordAudit(
        subOrg.agencyTenantId,
        subOrg.subOrgId,
        principalId,
        null,
        null,
        rlsPolicyKey,
        "denied",
        reason,
        "Target sub-organization is suspended"
      );
      throw new ForbiddenError("Cannot switch context into a suspended sub-organization");
    }

    const grant = this.findActiveSwitchGrant(subOrg.agencyTenantId, subOrg.subOrgId, principalId);
    if (grant === undefined) {
      this.recordAudit(
        subOrg.agencyTenantId,
        subOrg.subOrgId,
        principalId,
        null,
        null,
        rlsPolicyKey,
        "denied",
        reason,
        "No active delegated admin grant with context:switch scope"
      );
      throw new ForbiddenError(
        "Principal lacks an active delegated grant with context:switch scope for this sub-organization"
      );
    }

    return this.issueContextToken(subOrg, grant, reason, rlsPolicyKey, ttlSeconds);
  }

  verifyContextAccess(agencyTenantId: string, input: ContextVerificationInput): ContextVerificationResult {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const rawToken = assertNonEmpty(input.token, "token");
    const requestedSubOrgId = assertNonEmpty(input.requestedSubOrgId, "requestedSubOrgId");

    const record = this.tokensByValue.get(rawToken);
    if (record === undefined) {
      return this.deniedVerification("Unknown or invalid context token");
    }
    if (record.token !== this.signToken(record)) {
      return this.deniedVerification("Context token signature mismatch");
    }
    if (record.revoked) {
      return this.deniedVerification("Context token has been revoked");
    }
    if (Date.parse(record.expiresAt) <= this.nowProvider().getTime()) {
      return this.deniedVerification("Context token has expired");
    }
    return this.verifyTokenIsolation(record, tenantId, requestedSubOrgId, input.requiredScope);
  }

  revokeContextToken(agencyTenantId: string, tokenId: string): ContextSwitchToken {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const id = assertNonEmpty(tokenId, "tokenId");
    const existing = this.tokensById.get(id);
    if (existing === undefined) {
      throw new NotFoundError(`Context token not found: ${id}`);
    }
    if (existing.agencyTenantId !== tenantId) {
      throw new CrossTenantAccessError("Cannot revoke context token owned by another agency");
    }
    const revoked: ContextSwitchToken = {
      ...existing,
      revoked: true,
    };
    this.tokensById.set(id, revoked);
    this.tokensByValue.set(revoked.token, revoked);
    return revoked;
  }

  listContextAuditLog(
    agencyTenantId: string,
    filters?: { readonly subOrgId?: string; readonly limit?: number }
  ): ContextSwitchAuditEntry[] {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const filtered: ContextSwitchAuditEntry[] = [];
    for (const entry of this.auditEntries) {
      if (entry.agencyTenantId !== tenantId) {
        continue;
      }
      if (filters?.subOrgId !== undefined && entry.subOrgId !== filters.subOrgId) {
        continue;
      }
      filtered.push(entry);
    }
    const ordered = filtered.toSorted((left, right) => right.auditId.localeCompare(left.auditId));
    if (filters?.limit !== undefined && filters.limit > 0) {
      return ordered.slice(0, filters.limit);
    }
    return ordered;
  }

  getBillingRollup(agencyTenantId: string): AgencyBillingRollup {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const subOrgs = this.listSubOrgs(tenantId);
    let activeSubOrgs = 0;
    let totalSeatsAllocated = 0;
    let totalSeatsUsed = 0;
    let totalResponseVolume = 0;
    let totalResponseLimit = 0;
    let totalMonthlyRateCents = 0;

    const lines: SubOrgBillingLine[] = [];
    for (const org of subOrgs) {
      if (org.status === "active") {
        activeSubOrgs += 1;
      }
      totalSeatsAllocated += org.r20Usage.seatsAllocated;
      totalSeatsUsed += org.r20Usage.seatsUsed;
      totalResponseVolume += org.r20Usage.monthlyResponseVolume;
      totalResponseLimit += org.r20Usage.monthlyResponseLimit;
      totalMonthlyRateCents += org.r20Usage.monthlyRateCents;
      lines.push({
        subOrgId: org.subOrgId,
        clientName: org.clientName,
        status: org.status,
        planTier: org.r20Usage.planTier,
        seatsAllocated: org.r20Usage.seatsAllocated,
        seatsUsed: org.r20Usage.seatsUsed,
        monthlyResponseVolume: org.r20Usage.monthlyResponseVolume,
        monthlyResponseLimit: org.r20Usage.monthlyResponseLimit,
        monthlyRateCents: org.r20Usage.monthlyRateCents,
      });
    }

    const subOrgBreakdown = lines.toSorted((left, right) => {
      if (right.monthlyResponseVolume !== left.monthlyResponseVolume) {
        return right.monthlyResponseVolume - left.monthlyResponseVolume;
      }
      return left.subOrgId.localeCompare(right.subOrgId);
    });

    return {
      agencyTenantId: tenantId,
      totalSubOrgs: subOrgs.length,
      activeSubOrgs,
      totalSeatsAllocated,
      totalSeatsUsed,
      seatUtilizationPct: roundPct(totalSeatsUsed, totalSeatsAllocated),
      totalResponseVolume,
      totalResponseLimit,
      responseUtilizationPct: roundPct(totalResponseVolume, totalResponseLimit),
      totalMonthlyRateCents,
      subOrgBreakdown,
    };
  }

  getConsoleOverview(agencyTenantId: string): AgencyConsoleOverview {
    const tenantId = assertNonEmpty(agencyTenantId, "agencyTenantId");
    const subOrgs = this.listSubOrgs(tenantId);
    const billingRollup = this.getBillingRollup(tenantId);
    const grants = this.listDelegatedGrants(tenantId);
    const nowMs = this.nowProvider().getTime();
    let activeGrantCount = 0;
    for (const grant of grants) {
      if (this.isGrantActive(grant, nowMs)) {
        activeGrantCount += 1;
      }
    }
    const recentAuditCount = this.listContextAuditLog(tenantId).length;
    return {
      agencyTenantId: tenantId,
      subOrgs,
      billingRollup,
      activeGrantCount,
      recentAuditCount,
    };
  }

  private verifyTokenIsolation(
    record: ContextSwitchToken,
    tenantId: string,
    requestedSubOrgId: string,
    requiredScope?: DelegatedScope
  ): ContextVerificationResult {
    if (record.agencyTenantId !== tenantId) {
      return this.deniedVerification("Cross-agency context token isolation violation");
    }
    if (record.subOrgId !== requestedSubOrgId) {
      return this.deniedVerification(
        "Cross-sub-organization RLS isolation violation: token is scoped to a different client sub-org"
      );
    }
    if (requiredScope !== undefined && !record.scopes.includes(requiredScope)) {
      return this.deniedVerification(`Context token missing required scope: ${requiredScope}`);
    }
    return {
      allowed: true,
      reason: "Context verified under strict RLS tenant and sub-org isolation",
      agencyTenantId: record.agencyTenantId,
      subOrgId: record.subOrgId,
      rlsPolicyKey: record.rlsPolicyKey,
      principalId: record.principalId,
    };
  }

  private deniedVerification(reason: string): ContextVerificationResult {
    return {
      allowed: false,
      reason,
      agencyTenantId: null,
      subOrgId: null,
      rlsPolicyKey: null,
      principalId: null,
    };
  }

  private issueContextToken(
    subOrg: SubOrgRecord,
    grant: DelegatedAdminGrant,
    reason: string,
    rlsPolicyKey: string,
    ttlSeconds: number
  ): ContextSwitchToken {
    const now = this.nowProvider();
    const issuedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
    const tokenId = this.nextId("ctx", `${subOrg.subOrgId}:${grant.principalId}`);

    const unsignedToken: ContextSwitchToken = {
      tokenId,
      token: "",
      agencyTenantId: subOrg.agencyTenantId,
      subOrgId: subOrg.subOrgId,
      principalId: grant.principalId,
      grantId: grant.grantId,
      rlsPolicyKey,
      scopes: grant.scopes,
      issuedAt,
      expiresAt,
      revoked: false,
    };
    const signedToken: ContextSwitchToken = {
      ...unsignedToken,
      token: this.signToken(unsignedToken),
    };

    this.tokensById.set(tokenId, signedToken);
    this.tokensByValue.set(signedToken.token, signedToken);
    this.recordAudit(
      subOrg.agencyTenantId,
      subOrg.subOrgId,
      grant.principalId,
      grant.grantId,
      tokenId,
      rlsPolicyKey,
      "allowed",
      reason,
      `Issued scoped context token (${ttlSeconds}s TTL)`
    );
    return signedToken;
  }

  private signToken(record: ContextSwitchToken): string {
    const payload = [
      record.tokenId,
      record.agencyTenantId,
      record.subOrgId,
      record.principalId,
      record.grantId,
      record.rlsPolicyKey,
      record.issuedAt,
      record.expiresAt,
    ].join("|");
    const payloadDigest = fnv1aHex(payload);
    const signature = fnv1a64Hex(`${this.signingSecret}:${payload}`);
    return `agctx.${payloadDigest}.${signature}`;
  }

  private validateTtl(ttlSeconds?: number): number {
    if (ttlSeconds === undefined) {
      return DEFAULT_TTL_SECONDS;
    }
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < MIN_TTL_SECONDS || ttlSeconds > MAX_TTL_SECONDS) {
      throw new ValidationError(
        `ttlSeconds must be an integer between ${MIN_TTL_SECONDS} and ${MAX_TTL_SECONDS}`
      );
    }
    return ttlSeconds;
  }

  private findActiveSwitchGrant(
    agencyTenantId: string,
    subOrgId: string,
    principalId: string
  ): DelegatedAdminGrant | undefined {
    const nowMs = this.nowProvider().getTime();
    for (const grant of this.grants.values()) {
      if (
        grant.agencyTenantId === agencyTenantId &&
        grant.subOrgId === subOrgId &&
        grant.principalId === principalId &&
        this.isGrantActive(grant, nowMs) &&
        grant.scopes.includes("context:switch")
      ) {
        return grant;
      }
    }
    return undefined;
  }

  private isGrantActive(grant: DelegatedAdminGrant, nowMs: number): boolean {
    if (grant.status !== "active") {
      return false;
    }
    if (grant.expiresAt !== null && Date.parse(grant.expiresAt) <= nowMs) {
      return false;
    }
    return true;
  }

  private assertUniqueSlugAndDomain(
    agencyTenantId: string,
    slug: string,
    customDomain: string,
    ignoreSubOrgId: string | null
  ): void {
    for (const existing of this.subOrgs.values()) {
      if (existing.subOrgId === ignoreSubOrgId) {
        continue;
      }
      if (existing.branding.customDomain === customDomain) {
        throw new ConflictError(`Custom domain is already assigned: ${customDomain}`);
      }
      if (existing.agencyTenantId === agencyTenantId && existing.slug === slug) {
        throw new ConflictError(`Sub-organization slug already exists in agency: ${slug}`);
      }
    }
  }

  private recordAudit(
    agencyTenantId: string,
    subOrgId: string,
    principalId: string,
    grantId: string | null,
    tokenId: string | null,
    rlsPolicyKey: string,
    outcome: "allowed" | "denied",
    reason: string,
    detail: string
  ): void {
    const auditId = this.nextId("audit", `${agencyTenantId}:${subOrgId}:${outcome}`);
    this.auditEntries.push({
      auditId,
      agencyTenantId,
      subOrgId,
      principalId,
      grantId,
      tokenId,
      rlsPolicyKey,
      outcome,
      reason,
      detail,
      timestamp: this.nowProvider().toISOString(),
    });
  }

  private nextId(prefix: string, seed: string): string {
    this.sequence += 1;
    const seq = String(this.sequence).padStart(5, "0");
    const suffix = fnv1aHex(`${prefix}:${seq}:${seed}`);
    return `${prefix}_${seq}_${suffix}`;
  }
}
