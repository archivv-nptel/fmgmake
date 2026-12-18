export type SubOrgStatus = "active" | "suspended" | "onboarding";

export type BillingPlanTier = "starter" | "growth" | "enterprise";

export type DelegatedAdminRole = "suborg_owner" | "suborg_admin" | "suborg_analyst" | "suborg_billing_viewer";

export type DelegatedScope =
  | "branding:write"
  | "context:switch"
  | "billing:read"
  | "responses:read"
  | "members:manage";

export type ContextSwitchOutcome = "allowed" | "denied";

export interface WhiteLabelBranding {
  readonly brandName: string;
  readonly logoUrl: string;
  readonly primaryColor: string;
  readonly customDomain: string;
}

export interface WhiteLabelBrandingUpdate {
  readonly brandName?: string;
  readonly logoUrl?: string;
  readonly primaryColor?: string;
  readonly customDomain?: string;
}

export interface SubOrgBillingUsage {
  readonly seatsAllocated: number;
  readonly seatsUsed: number;
  readonly monthlyResponseVolume: number;
  readonly monthlyResponseLimit: number;
  readonly planTier: BillingPlanTier;
  readonly monthlyRateCents: number;
}

export interface SubOrgUsageUpdate {
  readonly seatsAllocated?: number;
  readonly seatsUsed?: number;
  readonly monthlyResponseVolume?: number;
  readonly monthlyResponseLimit?: number;
  readonly planTier?: BillingPlanTier;
  readonly monthlyRateCents?: number;
}

export interface SubOrgRecord {
  readonly subOrgId: string;
  readonly agencyTenantId: string;
  readonly clientName: string;
  readonly slug: string;
  readonly status: SubOrgStatus;
  readonly branding: WhiteLabelBranding;
  readonly r20Usage: SubOrgBillingUsage;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateSubOrgInput {
  readonly clientName: string;
  readonly slug?: string;
  readonly status?: SubOrgStatus;
  readonly branding: WhiteLabelBranding;
  readonly r20Usage?: SubOrgUsageUpdate;
}

export interface DelegatedAdminGrant {
  readonly grantId: string;
  readonly agencyTenantId: string;
  readonly subOrgId: string;
  readonly principalId: string;
  readonly role: DelegatedAdminRole;
  readonly scopes: readonly DelegatedScope[];
  readonly grantedBy: string;
  readonly grantedAt: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly status: "active" | "revoked";
}

export interface CreateDelegatedGrantInput {
  readonly subOrgId: string;
  readonly principalId: string;
  readonly role: DelegatedAdminRole;
  readonly scopes?: readonly DelegatedScope[];
  readonly grantedBy: string;
  readonly expiresAt?: string | null;
}

export interface ContextSwitchInput {
  readonly subOrgId: string;
  readonly principalId: string;
  readonly reason: string;
  readonly ttlSeconds?: number;
}

export interface ContextSwitchToken {
  readonly tokenId: string;
  readonly token: string;
  readonly agencyTenantId: string;
  readonly subOrgId: string;
  readonly principalId: string;
  readonly grantId: string;
  readonly rlsPolicyKey: string;
  readonly scopes: readonly DelegatedScope[];
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly revoked: boolean;
}

export interface ContextSwitchAuditEntry {
  readonly auditId: string;
  readonly agencyTenantId: string;
  readonly subOrgId: string;
  readonly principalId: string;
  readonly grantId: string | null;
  readonly tokenId: string | null;
  readonly rlsPolicyKey: string;
  readonly outcome: ContextSwitchOutcome;
  readonly reason: string;
  readonly detail: string;
  readonly timestamp: string;
}

export interface ContextVerificationInput {
  readonly token: string;
  readonly requestedSubOrgId: string;
  readonly requiredScope?: DelegatedScope;
}

export interface ContextVerificationResult {
  readonly allowed: boolean;
  readonly reason: string;
  readonly agencyTenantId: string | null;
  readonly subOrgId: string | null;
  readonly rlsPolicyKey: string | null;
  readonly principalId: string | null;
}

export interface SubOrgBillingLine {
  readonly subOrgId: string;
  readonly clientName: string;
  readonly status: SubOrgStatus;
  readonly planTier: BillingPlanTier;
  readonly seatsAllocated: number;
  readonly seatsUsed: number;
  readonly monthlyResponseVolume: number;
  readonly monthlyResponseLimit: number;
  readonly monthlyRateCents: number;
}

export interface AgencyBillingRollup {
  readonly agencyTenantId: string;
  readonly totalSubOrgs: number;
  readonly activeSubOrgs: number;
  readonly totalSeatsAllocated: number;
  readonly totalSeatsUsed: number;
  readonly seatUtilizationPct: number;
  readonly totalResponseVolume: number;
  readonly totalResponseLimit: number;
  readonly responseUtilizationPct: number;
  readonly totalMonthlyRateCents: number;
  readonly subOrgBreakdown: readonly SubOrgBillingLine[];
}

export interface AgencyConsoleOverview {
  readonly agencyTenantId: string;
  readonly subOrgs: readonly SubOrgRecord[];
  readonly billingRollup: AgencyBillingRollup;
  readonly activeGrantCount: number;
  readonly recentAuditCount: number;
}

export class ConsoleError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "ConsoleError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ValidationError extends ConsoleError {
  constructor(message: string) {
    super("VALIDATION_ERROR", message, 400);
    this.name = "ValidationError";
  }
}

export class UnauthorizedError extends ConsoleError {
  constructor(message: string) {
    super("UNAUTHORIZED", message, 401);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends ConsoleError {
  constructor(message: string) {
    super("FORBIDDEN", message, 403);
    this.name = "ForbiddenError";
  }
}

export class CrossTenantAccessError extends ConsoleError {
  constructor(message: string) {
    super("CROSS_TENANT_ACCESS_DENIED", message, 403);
    this.name = "CrossTenantAccessError";
  }
}

export class NotFoundError extends ConsoleError {
  constructor(message: string) {
    super("NOT_FOUND", message, 404);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends ConsoleError {
  constructor(message: string) {
    super("CONFLICT", message, 409);
    this.name = "ConflictError";
  }
}
