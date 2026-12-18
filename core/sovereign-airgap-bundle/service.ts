import {
  type AirGapBundleArtifact,
  type AirGapEndpointsConfig,
  type BuildAirGapBundleInput,
  DEPLOY_TARGET_MAX_MINUTES,
  type EgressAuditReport,
  type EgressViolation,
  type EndpointKind,
  type HelmValuesManifest,
  type IssueLicenseInput,
  type LicenseVerificationResult,
  type OfflineLicensePayload,
  type ReadinessChecklistItem,
  type SignedOfflineLicense,
  type TenantAirGapInspection,
  type VerifyLicenseInput,
} from "./types";

const FNV_OFFSET_BASIS_32 = 0x811c9dc5;
const FNV_PRIME_32 = 0x01000193;
const FNV_LANE_SALTS = ["lane0:sovereign", "lane1:airgap", "lane2:spicedb", "lane3:e2ee"] as const;

const LICENSE_KEY_PREFIX = "SOV1" as const;
const DEFAULT_CHART_VERSION = "1.0.0" as const;
const DEFAULT_ALLOWED_CIDRS = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"] as const;
const DEFAULT_SIGNING_SECRET = "fmgmake-sovereign-airgap-local-root-key-v1" as const;
const MS_PER_DAY = 86_400_000;

const INTERNAL_HOST_SUFFIXES = [
  ".local",
  ".internal",
  ".cluster.local",
  ".svc",
  ".airgap",
  ".lan",
  ".corp",
] as const;

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "grpc:", "grpcs:", "postgres:", "postgresql:"]);

function fnv1a32(input: string): number {
  let hash = FNV_OFFSET_BASIS_32;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME_32);
  }
  return hash >>> 0;
}

export function computeFnv1a128Hex(input: string): string {
  const lanes = Array.from({ length: FNV_LANE_SALTS.length }, (_, idx) => {
    const salt = FNV_LANE_SALTS[idx];
    return fnv1a32(`${salt}:${input}`).toString(16).padStart(8, "0");
  });
  return lanes.join("");
}

function computeKeyedSignature(canonicalData: string, secret: string): string {
  const inner = computeFnv1a128Hex(`${secret}|inner|${canonicalData}`);
  return computeFnv1a128Hex(`${secret}|outer|${inner}|${canonicalData}`);
}

function encodeUtf8Hex(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return Array.from({ length: bytes.length }, (_, idx) => bytes[idx].toString(16).padStart(2, "0")).join("");
}

function decodeUtf8Hex(hex: string): string | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const byteLength = hex.length / 2;
  const bytes = Uint8Array.from({ length: byteLength }, (_, idx) =>
    Number.parseInt(hex.slice(idx * 2, idx * 2 + 2), 16)
  );
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const nums = parts.map((part) => Number(part));
  const validOctets = nums.every(
    (num, idx) => /^\d+$/.test(parts[idx]) && Number.isInteger(num) && num >= 0 && num <= 255
  );
  if (!validOctets) {
    return false;
  }
  const [a, b] = nums;
  if (a === 10 || a === 127) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  return a === 172 && b >= 16 && b <= 31;
}

function isInternalHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (normalized.length === 0) {
    return false;
  }
  if (normalized === "localhost" || normalized === "::1") {
    return true;
  }
  if (isPrivateIpv4(normalized)) {
    return true;
  }
  return INTERNAL_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

function parseEndpointHost(rawEndpoint: string, allowBareRegistry: boolean): string | null {
  const trimmed = rawEndpoint.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const candidate = allowBareRegistry && !trimmed.includes("://") ? `https://${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.hostname;
  } catch {
    return null;
  }
}

function checkSingleEndpoint(
  endpointKind: EndpointKind,
  rawValue: string,
  allowBareRegistry: boolean
): EgressViolation | null {
  const host = parseEndpointHost(rawValue, allowBareRegistry);
  if (host === null) {
    return {
      endpointKind,
      value: rawValue,
      reason: `Invalid or unparseable ${endpointKind} endpoint URL`,
    };
  }
  if (!isInternalHostname(host)) {
    return {
      endpointKind,
      value: rawValue,
      reason: `Non-internal/public host "${host}" is forbidden in air-gap mode`,
    };
  }
  return null;
}

export function validateAirGapEndpoints(
  tenantId: string,
  endpoints: AirGapEndpointsConfig,
  nowIso?: string
): EgressAuditReport {
  const violations: EgressViolation[] = [];
  const checks: readonly (readonly [EndpointKind, string, boolean])[] = [
    ["llm", endpoints.llmEndpoint, false],
    ["database", endpoints.databaseEndpoint, false],
    ["spicedb", endpoints.spicedbEndpoint, false],
    ["imageRegistry", endpoints.imageRegistryEndpoint, true],
  ];

  for (const [kind, value, allowBare] of checks) {
    const violation = checkSingleEndpoint(kind, value, allowBare);
    if (violation !== null) {
      violations.push(violation);
    }
  }

  if (endpoints.telemetryEnabled) {
    violations.push({
      endpointKind: "telemetry",
      value: endpoints.telemetryEndpoint ?? "enabled",
      reason: "External or active telemetry must be disabled in air-gap environments",
    });
  } else if (endpoints.telemetryEndpoint !== null && endpoints.telemetryEndpoint.trim().length > 0) {
    const telemetryViolation = checkSingleEndpoint("telemetry", endpoints.telemetryEndpoint, false);
    if (telemetryViolation !== null) {
      violations.push(telemetryViolation);
    }
  }

  const sortedViolations = violations.toSorted((a, b) => a.endpointKind.localeCompare(b.endpointKind));

  return {
    tenantId,
    passed: sortedViolations.length === 0,
    checkedAt: nowIso ?? new Date().toISOString(),
    checkedEndpoints: 5,
    violations: sortedViolations,
  };
}

function serializeLicensePayload(payload: OfflineLicensePayload): string {
  return JSON.stringify({
    licenseId: payload.licenseId,
    tenantId: payload.tenantId,
    tier: payload.tier,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    maxSeats: payload.maxSeats,
    maxPods: payload.maxPods,
    environmentProfile: payload.environmentProfile,
  });
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function narrowLicenseTier(value: unknown): OfflineLicensePayload["tier"] | null {
  if (value === "sovereign-standard" || value === "sovereign-defense" || value === "sovereign-clinical") {
    return value;
  }
  return null;
}

function narrowEnvironmentProfile(value: unknown): OfflineLicensePayload["environmentProfile"] | null {
  if (
    value === "government" ||
    value === "defense" ||
    value === "hospital" ||
    value === "critical-infrastructure"
  ) {
    return value;
  }
  return null;
}

function parseLicensePayload(rawJson: string): OfflineLicensePayload | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isRecordObject(parsed)) {
      return null;
    }
    const tier = narrowLicenseTier(parsed.tier);
    const environmentProfile = narrowEnvironmentProfile(parsed.environmentProfile);
    if (
      typeof parsed.licenseId !== "string" ||
      typeof parsed.tenantId !== "string" ||
      tier === null ||
      typeof parsed.issuedAt !== "string" ||
      typeof parsed.expiresAt !== "string" ||
      typeof parsed.maxSeats !== "number" ||
      typeof parsed.maxPods !== "number" ||
      environmentProfile === null
    ) {
      return null;
    }
    return {
      licenseId: parsed.licenseId,
      tenantId: parsed.tenantId,
      tier,
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
      maxSeats: parsed.maxSeats,
      maxPods: parsed.maxPods,
      environmentProfile,
    };
  } catch {
    return null;
  }
}

function buildReadinessChecklist(namespace: string): readonly ReadinessChecklistItem[] {
  return [
    {
      id: "airgap-01",
      step: "Mirror container images into internal OCI registry and verify digests",
      estimatedMinutes: 6,
      required: true,
      component: "helm",
    },
    {
      id: "airgap-02",
      step: "Mount offline FNV-1a signed license key and verify tenant seat/pod quotas",
      estimatedMinutes: 2,
      required: true,
      component: "license",
    },
    {
      id: "airgap-03",
      step: `Apply default-deny egress NetworkPolicy in namespace "${namespace}"`,
      estimatedMinutes: 3,
      required: true,
      component: "egress-firewall",
    },
    {
      id: "airgap-04",
      step: "Bootstrap offline SpiceDB datastore and load authorization schema",
      estimatedMinutes: 5,
      required: true,
      component: "spicedb",
    },
    {
      id: "airgap-05",
      step: "Enable local R38 fail-closed policy enforcer hook without external calls",
      estimatedMinutes: 4,
      required: true,
      component: "r38-hook",
    },
    {
      id: "airgap-06",
      step: "Bind local HSM R08 E2EE keys and execute Helm chart installation",
      estimatedMinutes: 4,
      required: true,
      component: "r08-e2ee",
    },
  ];
}

function renderHelmValuesYaml(manifest: HelmValuesManifest): string {
  const cidrLines = manifest.networkPolicy.allowedCidrs.map((cidr) => `    - "${cidr}"`).join("\n");

  return [
    `apiVersion: "${manifest.apiVersion}"`,
    `chartName: "${manifest.chartName}"`,
    `chartVersion: "${manifest.chartVersion}"`,
    `tenantId: "${manifest.tenantId}"`,
    `namespace: "${manifest.namespace}"`,
    `environmentProfile: "${manifest.environmentProfile}"`,
    "networkPolicy:",
    "  defaultDenyEgress: true",
    "  externalTelemetryDisabled: true",
    "  allowedCidrs:",
    cidrLines,
    "imageRegistry:",
    `  endpoint: "${manifest.imageRegistry.endpoint}"`,
    `  pullPolicy: "${manifest.imageRegistry.pullPolicy}"`,
    "  airGapMirrored: true",
    "llm:",
    `  endpoint: "${manifest.llm.endpoint}"`,
    `  mode: "${manifest.llm.mode}"`,
    "database:",
    `  endpoint: "${manifest.database.endpoint}"`,
    `  tlsMode: "${manifest.database.tlsMode}"`,
    "spicedb:",
    "  enabled: true",
    "  offlineMode: true",
    `  endpoint: "${manifest.spicedb.endpoint}"`,
    `  datastoreEngine: "${manifest.spicedb.datastoreEngine}"`,
    "r38Hook:",
    "  enabled: true",
    `  mode: "${manifest.r38Hook.mode}"`,
    `  policyBundlePath: "${manifest.r38Hook.policyBundlePath}"`,
    "  failClosed: true",
    "r08E2ee:",
    "  enabled: true",
    `  keyCustody: "${manifest.r08E2ee.keyCustody}"`,
    `  cipherSuite: "${manifest.r08E2ee.cipherSuite}"`,
    "  externalKmsDisabled: true",
    "license:",
    `  licenseId: "${manifest.license.licenseId}"`,
    `  tier: "${manifest.license.tier}"`,
    `  maxSeats: ${manifest.license.maxSeats}`,
    `  maxPods: ${manifest.license.maxPods}`,
    `  expiresAt: "${manifest.license.expiresAt}"`,
  ].join("\n");
}

function validateLicenseBounds(payload: OfflineLicensePayload, input: VerifyLicenseInput): string | null {
  if (payload.tenantId !== input.tenantId) {
    return "License tenant mismatch: cross-tenant license usage is prohibited";
  }
  const nowMs = Date.parse(input.nowIso ?? new Date().toISOString());
  const expiryMs = Date.parse(payload.expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(expiryMs) || nowMs > expiryMs) {
    return "Offline license has expired";
  }
  if (input.requestedSeats !== undefined && input.requestedSeats > payload.maxSeats) {
    return `Requested seats (${input.requestedSeats}) exceed license limit (${payload.maxSeats})`;
  }
  if (input.requestedPods !== undefined && input.requestedPods > payload.maxPods) {
    return `Requested pods (${input.requestedPods}) exceed license limit (${payload.maxPods})`;
  }
  return null;
}

export class SovereignAirGapBundleService {
  private readonly signingSecret: string;
  private readonly bundlesByTenant = new Map<string, AirGapBundleArtifact[]>();
  private readonly latestAuditByTenant = new Map<string, EgressAuditReport>();
  private readonly licensesByTenant = new Map<string, SignedOfflineLicense[]>();

  public constructor(signingSecret: string = DEFAULT_SIGNING_SECRET) {
    this.signingSecret = signingSecret;
  }

  public issueOfflineLicense(input: IssueLicenseInput): SignedOfflineLicense {
    const tenantId = input.tenantId.trim();
    if (tenantId.length === 0) {
      throw new Error("tenantId is required to issue an offline license");
    }
    if (!Number.isInteger(input.maxSeats) || input.maxSeats <= 0) {
      throw new Error("maxSeats must be a positive integer");
    }
    if (!Number.isInteger(input.maxPods) || input.maxPods <= 0) {
      throw new Error("maxPods must be a positive integer");
    }
    if (!Number.isInteger(input.validDays) || input.validDays <= 0) {
      throw new Error("validDays must be a positive integer");
    }

    const issuedAt = input.nowIso ?? new Date().toISOString();
    const issuedMs = Date.parse(issuedAt);
    if (Number.isNaN(issuedMs)) {
      throw new Error("nowIso must be a valid ISO-8601 timestamp");
    }
    const expiresAt = new Date(issuedMs + input.validDays * MS_PER_DAY).toISOString();

    const idSeed = `${tenantId}|${input.tier}|${input.environmentProfile}|${issuedAt}|${input.maxSeats}|${input.maxPods}`;
    const licenseId = `lic-${computeFnv1a128Hex(idSeed).slice(0, 12)}`;

    const payload: OfflineLicensePayload = {
      licenseId,
      tenantId,
      tier: input.tier,
      issuedAt,
      expiresAt,
      maxSeats: input.maxSeats,
      maxPods: input.maxPods,
      environmentProfile: input.environmentProfile,
    };

    const canonical = serializeLicensePayload(payload);
    const signature = computeKeyedSignature(canonical, this.signingSecret);
    const licenseKey = `${LICENSE_KEY_PREFIX}.${encodeUtf8Hex(canonical)}.${signature}`;

    const signed: SignedOfflineLicense = {
      payload,
      algorithm: "fnv1a-keyed-128",
      signature,
      licenseKey,
    };

    const existing = this.licensesByTenant.get(tenantId) ?? [];
    this.licensesByTenant.set(tenantId, [...existing, signed]);
    return signed;
  }

  public verifyOfflineLicense(input: VerifyLicenseInput): LicenseVerificationResult {
    const tenantId = input.tenantId.trim();
    const parts = input.licenseKey.trim().split(".");
    if (parts.length !== 3 || parts[0] !== LICENSE_KEY_PREFIX) {
      return {
        valid: false,
        tenantId,
        reason: "Malformed offline license key format",
        payload: null,
      };
    }

    const decodedJson = decodeUtf8Hex(parts[1]);
    if (decodedJson === null) {
      return {
        valid: false,
        tenantId,
        reason: "Corrupted offline license payload encoding",
        payload: null,
      };
    }

    const payload = parseLicensePayload(decodedJson);
    if (payload === null) {
      return {
        valid: false,
        tenantId,
        reason: "Invalid offline license payload schema",
        payload: null,
      };
    }

    const expectedSignature = computeKeyedSignature(serializeLicensePayload(payload), this.signingSecret);
    if (expectedSignature !== parts[2]) {
      return {
        valid: false,
        tenantId,
        reason: "Offline license signature verification failed",
        payload: null,
      };
    }

    const boundFailure = validateLicenseBounds(payload, {
      ...input,
      tenantId,
    });
    if (boundFailure !== null) {
      return {
        valid: false,
        tenantId,
        reason: boundFailure,
        payload,
      };
    }

    return {
      valid: true,
      tenantId,
      reason: "Offline license verified",
      payload,
    };
  }

  public buildAirGapBundle(input: BuildAirGapBundleInput): AirGapBundleArtifact {
    const tenantId = input.tenantId.trim();
    const namespace = input.namespace.trim();
    if (tenantId.length === 0 || namespace.length === 0) {
      throw new Error("tenantId and namespace are required");
    }

    const verification = this.verifyOfflineLicense({
      tenantId,
      licenseKey: input.licenseKey,
      nowIso: input.nowIso,
    });
    if (!verification.valid || verification.payload === null) {
      throw new Error(`License verification failed: ${verification.reason}`);
    }

    const createdAt = input.nowIso ?? new Date().toISOString();
    const egressAudit = validateAirGapEndpoints(tenantId, input.endpoints, createdAt);
    this.latestAuditByTenant.set(tenantId, egressAudit);
    if (!egressAudit.passed) {
      const summary = egressAudit.violations.map((v) => `${v.endpointKind}: ${v.reason}`).join("; ");
      throw new Error(`Zero-egress validation failed: ${summary}`);
    }

    const allowedCidrs = (input.allowedCidrs ?? DEFAULT_ALLOWED_CIDRS).toSorted((a, b) => a.localeCompare(b));
    const helmValues: HelmValuesManifest = {
      apiVersion: "v2",
      chartName: "fmgmake-sovereign-airgap",
      chartVersion: input.chartVersion ?? DEFAULT_CHART_VERSION,
      tenantId,
      namespace,
      environmentProfile: input.environmentProfile,
      networkPolicy: {
        defaultDenyEgress: true,
        allowedCidrs,
        externalTelemetryDisabled: true,
      },
      imageRegistry: {
        endpoint: input.endpoints.imageRegistryEndpoint.trim(),
        pullPolicy: "IfNotPresent",
        airGapMirrored: true,
      },
      llm: {
        endpoint: input.endpoints.llmEndpoint.trim(),
        mode: "local-only",
      },
      database: {
        endpoint: input.endpoints.databaseEndpoint.trim(),
        tlsMode: "require",
      },
      spicedb: {
        enabled: true,
        offlineMode: true,
        endpoint: input.endpoints.spicedbEndpoint.trim(),
        datastoreEngine: "postgres",
      },
      r38Hook: {
        enabled: true,
        mode: "local-enforcer",
        policyBundlePath: `/etc/fmgmake/${tenantId}/r38-policy-bundle.json`,
        failClosed: true,
      },
      r08E2ee: {
        enabled: true,
        keyCustody: "customer-hsm-local",
        cipherSuite: "AES-256-GCM",
        externalKmsDisabled: true,
      },
      license: {
        licenseId: verification.payload.licenseId,
        tier: verification.payload.tier,
        maxSeats: verification.payload.maxSeats,
        maxPods: verification.payload.maxPods,
        expiresAt: verification.payload.expiresAt,
      },
    };

    const helmValuesYaml = renderHelmValuesYaml(helmValues);
    const readinessChecklist = buildReadinessChecklist(namespace);
    const estimatedDeployMinutes = readinessChecklist.reduce(
      (total, item) => total + item.estimatedMinutes,
      0
    );
    const bundleChecksum = computeFnv1a128Hex(
      `${helmValuesYaml}\n---\n${JSON.stringify(readinessChecklist)}`
    );
    const bundleId = `airgap-${bundleChecksum.slice(0, 12)}`;

    const artifact: AirGapBundleArtifact = {
      bundleId,
      tenantId,
      createdAt,
      checksumAlgorithm: "fnv1a-128",
      bundleChecksum,
      estimatedDeployMinutes,
      meetsThirtyMinuteTarget: estimatedDeployMinutes < DEPLOY_TARGET_MAX_MINUTES,
      egressAudit,
      helmValues,
      helmValuesYaml,
      readinessChecklist,
    };

    const existing = this.bundlesByTenant.get(tenantId) ?? [];
    this.bundlesByTenant.set(tenantId, [...existing, artifact]);
    return artifact;
  }

  public inspectTenantAirGapState(tenantId: string): TenantAirGapInspection {
    const normalizedTenant = tenantId.trim();
    const bundles = (this.bundlesByTenant.get(normalizedTenant) ?? []).toSorted((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );
    const latestEgressAudit = this.latestAuditByTenant.get(normalizedTenant) ?? null;
    const licenses = this.licensesByTenant.get(normalizedTenant) ?? [];

    return {
      tenantId: normalizedTenant,
      bundleCount: bundles.length,
      bundles,
      latestEgressAudit,
      activeLicenseCount: licenses.length,
    };
  }
}

export function createSovereignAirGapBundleService(signingSecret?: string): SovereignAirGapBundleService {
  return new SovereignAirGapBundleService(signingSecret);
}
