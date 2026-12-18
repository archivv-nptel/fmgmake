export type DomainLifecycleStatus = "pending_dns" | "dns_failed" | "provisioning_tls" | "active";

export type TlsCertificateStatus = "not_started" | "pending_validation" | "issuing" | "active" | "failed";

export interface BrandTheme {
  brandName: string;
  primaryColor: string;
  backgroundColor: string;
  logoUrl?: string;
  faviconUrl?: string;
  hidePlatformBranding: true;
}

export interface BrandThemeInput {
  brandName: string;
  primaryColor: string;
  backgroundColor: string;
  logoUrl?: string;
  faviconUrl?: string;
}

export interface BrandFormRoute {
  slug: string;
  formId: string;
  title: string;
  active: boolean;
}

export interface DnsRecordSpec {
  type: "TXT" | "CNAME";
  host: string;
  value: string;
  ttl: number;
}

export interface VerificationGuide {
  hostname: string;
  summary: string;
  records: DnsRecordSpec[];
  diagnosticHints: string[];
}

export interface CustomDomainRecord {
  id: string;
  tenantId: string;
  brandId: string;
  hostname: string;
  status: DomainLifecycleStatus;
  tlsStatus: TlsCertificateStatus;
  verificationToken: string;
  cnameTarget: string;
  txtHost: string;
  txtValue: string;
  theme: BrandTheme;
  formRoutes: BrandFormRoute[];
  verificationGuide?: VerificationGuide;
  lastCheckedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterDomainInput {
  tenantId: string;
  brandId: string;
  hostname: string;
  theme: BrandThemeInput;
  formRoutes?: BrandFormRoute[];
}

export interface VerifyDomainDnsInput {
  tenantId: string;
  domainId: string;
  observedTxtValues: string[];
  observedCnameTarget?: string;
  tlsIssued?: boolean;
}

export interface VerifyDomainDnsResult {
  record: CustomDomainRecord;
  verified: boolean;
  verificationGuide?: VerificationGuide;
}

export interface ResolvedHostRoute {
  domainId: string;
  tenantId: string;
  brandId: string;
  hostname: string;
  theme: BrandTheme;
  cookieScope: string;
  activeFormRoutes: BrandFormRoute[];
}

export type CustomDomainHubErrorCode =
  | "INVALID_HOSTNAME"
  | "DUPLICATE_HOSTNAME"
  | "DOMAIN_NOT_FOUND"
  | "FORBIDDEN_TENANT"
  | "DOMAIN_NOT_ACTIVE"
  | "INVALID_INPUT";
