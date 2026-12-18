import type {
  BrandFormRoute,
  CustomDomainHubErrorCode,
  CustomDomainRecord,
  DnsRecordSpec,
  DomainLifecycleStatus,
  RegisterDomainInput,
  ResolvedHostRoute,
  TlsCertificateStatus,
  VerificationGuide,
  VerifyDomainDnsInput,
  VerifyDomainDnsResult,
} from "./types";

export const DEFAULT_CNAME_TARGET = "edge.custom-forms.fmgmake.net" as const;

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HOSTNAME_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export class CustomDomainHubError extends Error {
  readonly code: CustomDomainHubErrorCode;
  readonly statusCode: number;

  constructor(code: CustomDomainHubErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "CustomDomainHubError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function fnv1aHex(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function buildVerificationToken(tenantId: string, brandId: string, hostname: string): string {
  const seed = `${tenantId}:${brandId}:${hostname}`;
  const partA = fnv1aHex(seed);
  const partB = fnv1aHex(`cf-saas:${seed}`);
  return `fmg-verify-${partA}${partB}`;
}

export function isValidHostname(rawHostname: string): boolean {
  const normalized = rawHostname.trim().toLowerCase();
  if (normalized.length < 4 || normalized.length > 253) {
    return false;
  }
  if (
    normalized.includes("://") ||
    normalized.includes("/") ||
    normalized.includes(":") ||
    normalized.includes(" ") ||
    normalized.startsWith(".") ||
    normalized.endsWith(".") ||
    IPV4_REGEX.test(normalized)
  ) {
    return false;
  }

  const labels = normalized.split(".");
  if (labels.length < 2) {
    return false;
  }

  const tld = labels[labels.length - 1];
  if (!tld || tld.length < 2 || /^\d+$/.test(tld)) {
    return false;
  }

  return labels.every((label) => HOSTNAME_LABEL_REGEX.test(label));
}

export function normalizeHostname(rawHostname: string): string {
  const normalized = rawHostname.trim().toLowerCase();
  if (!isValidHostname(normalized)) {
    throw new CustomDomainHubError(
      "INVALID_HOSTNAME",
      `Invalid custom domain hostname: "${rawHostname}"`,
      400
    );
  }
  return normalized;
}

export function normalizeHostHeader(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  const colonIndex = trimmed.indexOf(":");
  const hostnameOnly = colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex);
  return normalizeHostname(hostnameOnly);
}

export function buildIsolatedCookieScope(hostname: string): string {
  return `SameSite=Lax; Secure; HttpOnly; Domain=${hostname}`;
}

export function buildDnsRecords(
  hostname: string,
  txtHost: string,
  txtValue: string,
  cnameTarget: string
): DnsRecordSpec[] {
  return [
    {
      type: "TXT",
      host: txtHost,
      value: txtValue,
      ttl: 300,
    },
    {
      type: "CNAME",
      host: hostname,
      value: cnameTarget,
      ttl: 300,
    },
  ];
}

export function buildVerificationGuide(
  record: CustomDomainRecord,
  observedTxtValues: string[],
  observedCnameTarget?: string
): VerificationGuide {
  const normalizedObservedTxt = observedTxtValues.map((value) => value.trim());
  const normalizedObservedCname = observedCnameTarget?.trim().toLowerCase() ?? "";
  const txtMatched = normalizedObservedTxt.includes(record.txtValue);
  const cnameMatched = normalizedObservedCname === record.cnameTarget;

  const diagnosticHints: string[] = [];
  if (!txtMatched) {
    if (normalizedObservedTxt.length === 0) {
      diagnosticHints.push(`No TXT record found at ${record.txtHost}. Add TXT value "${record.txtValue}".`);
    } else {
      diagnosticHints.push(
        `TXT record at ${record.txtHost} does not match expected token "${record.txtValue}".`
      );
    }
  }

  if (!cnameMatched) {
    if (!normalizedObservedCname) {
      diagnosticHints.push(
        `No CNAME record found for ${record.hostname}. Point it to "${record.cnameTarget}".`
      );
    } else {
      diagnosticHints.push(
        `CNAME for ${record.hostname} points to "${normalizedObservedCname}" instead of "${record.cnameTarget}".`
      );
    }
  }

  diagnosticHints.push(
    "Disable conflicting A/AAAA records on this hostname and allow up to 5 minutes for DNS TTL propagation."
  );

  return {
    hostname: record.hostname,
    summary: `DNS verification failed for ${record.hostname}. Configure both the TXT ownership record and CNAME routing target below.`,
    records: buildDnsRecords(record.hostname, record.txtHost, record.txtValue, record.cnameTarget),
    diagnosticHints,
  };
}

function resolveNextDomainState(
  currentStatus: DomainLifecycleStatus,
  dnsPassed: boolean,
  tlsIssued: boolean
): { status: DomainLifecycleStatus; tlsStatus: TlsCertificateStatus } {
  switch (currentStatus) {
    case "pending_dns":
    case "dns_failed":
    case "provisioning_tls":
    case "active": {
      if (!dnsPassed) {
        return { status: "dns_failed", tlsStatus: "failed" };
      }
      if (tlsIssued) {
        return { status: "active", tlsStatus: "active" };
      }
      return { status: "provisioning_tls", tlsStatus: "issuing" };
    }
    default: {
      throw new CustomDomainHubError(
        "INVALID_INPUT",
        `Unsupported domain lifecycle status: ${String(currentStatus)}`,
        400
      );
    }
  }
}

function cloneFormRoutes(routes: BrandFormRoute[]): BrandFormRoute[] {
  return routes.map((route) => ({ ...route }));
}

function cloneDomainRecord(record: CustomDomainRecord): CustomDomainRecord {
  return {
    ...record,
    theme: { ...record.theme },
    formRoutes: cloneFormRoutes(record.formRoutes),
    verificationGuide: record.verificationGuide
      ? {
          ...record.verificationGuide,
          records: record.verificationGuide.records.map((dnsRecord) => ({ ...dnsRecord })),
          diagnosticHints: [...record.verificationGuide.diagnosticHints],
        }
      : undefined,
  };
}

export class CustomDomainHubService {
  private readonly domainsById = new Map<string, CustomDomainRecord>();
  private readonly domainIdByHostname = new Map<string, string>();
  private sequence = 0;

  registerDomain(input: RegisterDomainInput): CustomDomainRecord {
    const tenantId = input.tenantId.trim();
    const brandId = input.brandId.trim();
    const brandName = input.theme.brandName.trim();

    if (!tenantId || !brandId || !brandName) {
      throw new CustomDomainHubError(
        "INVALID_INPUT",
        "tenantId, brandId, and theme.brandName are required.",
        400
      );
    }

    const hostname = normalizeHostname(input.hostname);
    if (this.domainIdByHostname.has(hostname)) {
      throw new CustomDomainHubError(
        "DUPLICATE_HOSTNAME",
        `Hostname "${hostname}" is already registered.`,
        409
      );
    }

    this.sequence += 1;
    const now = new Date().toISOString();
    const verificationToken = buildVerificationToken(tenantId, brandId, hostname);
    const id = `cdom_${fnv1aHex(`${tenantId}:${hostname}:${this.sequence}`)}_${this.sequence}`;
    const txtHost = `_cf-custom-hostname.${hostname}`;
    const txtValue = `fmg-domain-verification=${verificationToken}`;

    const formRoutes = (input.formRoutes ?? []).map((route) => ({
      slug: route.slug.trim().replace(/^\/+/, ""),
      formId: route.formId.trim(),
      title: route.title.trim(),
      active: route.active,
    }));

    const record: CustomDomainRecord = {
      id,
      tenantId,
      brandId,
      hostname,
      status: "pending_dns",
      tlsStatus: "not_started",
      verificationToken,
      cnameTarget: DEFAULT_CNAME_TARGET,
      txtHost,
      txtValue,
      theme: {
        brandName,
        primaryColor: input.theme.primaryColor.trim(),
        backgroundColor: input.theme.backgroundColor.trim(),
        logoUrl: input.theme.logoUrl?.trim(),
        faviconUrl: input.theme.faviconUrl?.trim(),
        hidePlatformBranding: true,
      },
      formRoutes,
      createdAt: now,
      updatedAt: now,
    };

    this.domainsById.set(id, record);
    this.domainIdByHostname.set(hostname, id);
    return cloneDomainRecord(record);
  }

  verifyDomainDns(input: VerifyDomainDnsInput): VerifyDomainDnsResult {
    const tenantId = input.tenantId.trim();
    const existing = this.domainsById.get(input.domainId);
    if (!existing) {
      throw new CustomDomainHubError("DOMAIN_NOT_FOUND", `Custom domain "${input.domainId}" not found.`, 404);
    }
    if (existing.tenantId !== tenantId) {
      throw new CustomDomainHubError(
        "FORBIDDEN_TENANT",
        "Cross-tenant access to custom domain is forbidden.",
        403
      );
    }

    const normalizedTxt = input.observedTxtValues.map((value) => value.trim());
    const normalizedCname = input.observedCnameTarget?.trim().toLowerCase() ?? "";
    const dnsPassed = normalizedTxt.includes(existing.txtValue) && normalizedCname === existing.cnameTarget;

    const nextState = resolveNextDomainState(existing.status, dnsPassed, Boolean(input.tlsIssued));
    const now = new Date().toISOString();

    const verificationGuide = dnsPassed
      ? undefined
      : buildVerificationGuide(existing, input.observedTxtValues, input.observedCnameTarget);

    const updated: CustomDomainRecord = {
      ...existing,
      status: nextState.status,
      tlsStatus: nextState.tlsStatus,
      verificationGuide,
      lastCheckedAt: now,
      updatedAt: now,
    };

    this.domainsById.set(existing.id, updated);

    return {
      record: cloneDomainRecord(updated),
      verified: dnsPassed,
      verificationGuide: updated.verificationGuide
        ? {
            ...updated.verificationGuide,
            records: updated.verificationGuide.records.map((dnsRecord) => ({ ...dnsRecord })),
            diagnosticHints: [...updated.verificationGuide.diagnosticHints],
          }
        : undefined,
    };
  }

  resolveHost(hostHeader: string, tenantId?: string): ResolvedHostRoute {
    const hostname = normalizeHostHeader(hostHeader);
    const domainId = this.domainIdByHostname.get(hostname);
    if (!domainId) {
      throw new CustomDomainHubError(
        "DOMAIN_NOT_FOUND",
        `No custom domain registered for host "${hostname}".`,
        404
      );
    }

    const record = this.domainsById.get(domainId);
    if (!record) {
      throw new CustomDomainHubError(
        "DOMAIN_NOT_FOUND",
        `Custom domain record for host "${hostname}" not found.`,
        404
      );
    }

    if (tenantId !== undefined && record.tenantId !== tenantId.trim()) {
      throw new CustomDomainHubError(
        "FORBIDDEN_TENANT",
        "Cross-tenant access to custom domain host is forbidden.",
        403
      );
    }

    if (record.status !== "active") {
      throw new CustomDomainHubError(
        "DOMAIN_NOT_ACTIVE",
        `Custom domain "${hostname}" is not active (current status: ${record.status}).`,
        409
      );
    }

    const activeFormRoutes = record.formRoutes
      .filter((route) => route.active)
      .toSorted((left, right) => left.slug.localeCompare(right.slug))
      .map((route) => ({ ...route }));

    return {
      domainId: record.id,
      tenantId: record.tenantId,
      brandId: record.brandId,
      hostname: record.hostname,
      theme: { ...record.theme, hidePlatformBranding: true },
      cookieScope: buildIsolatedCookieScope(record.hostname),
      activeFormRoutes,
    };
  }

  listDomains(tenantId: string): CustomDomainRecord[] {
    const normalizedTenantId = tenantId.trim();
    if (!normalizedTenantId) {
      throw new CustomDomainHubError("INVALID_INPUT", "tenantId is required.", 400);
    }

    const matching: CustomDomainRecord[] = [];
    for (const record of this.domainsById.values()) {
      if (record.tenantId === normalizedTenantId) {
        matching.push(cloneDomainRecord(record));
      }
    }

    return matching.toSorted((left, right) => left.hostname.localeCompare(right.hostname));
  }
}

export function createCustomDomainHubService(): CustomDomainHubService {
  return new CustomDomainHubService();
}
