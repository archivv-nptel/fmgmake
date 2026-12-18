export const AIRGAP_ENVIRONMENT_PROFILES = [
  "government",
  "defense",
  "hospital",
  "critical-infrastructure",
] as const;

export type AirGapEnvironmentProfile = (typeof AIRGAP_ENVIRONMENT_PROFILES)[number];

export const LICENSE_TIERS = ["sovereign-standard", "sovereign-defense", "sovereign-clinical"] as const;

export type LicenseTier = (typeof LICENSE_TIERS)[number];

export const ENDPOINT_KINDS = ["llm", "database", "spicedb", "telemetry", "imageRegistry"] as const;

export type EndpointKind = (typeof ENDPOINT_KINDS)[number];

export const READINESS_COMPONENTS = [
  "helm",
  "spicedb",
  "r38-hook",
  "r08-e2ee",
  "egress-firewall",
  "license",
] as const;

export type ReadinessComponent = (typeof READINESS_COMPONENTS)[number];

export const DEPLOY_TARGET_MAX_MINUTES = 30 as const;

export interface AirGapEndpointsConfig {
  readonly llmEndpoint: string;
  readonly databaseEndpoint: string;
  readonly spicedbEndpoint: string;
  readonly telemetryEndpoint: string | null;
  readonly telemetryEnabled: boolean;
  readonly imageRegistryEndpoint: string;
}

export interface EgressViolation {
  readonly endpointKind: EndpointKind;
  readonly value: string;
  readonly reason: string;
}

export interface EgressAuditReport {
  readonly tenantId: string;
  readonly passed: boolean;
  readonly checkedAt: string;
  readonly checkedEndpoints: number;
  readonly violations: readonly EgressViolation[];
}

export interface OfflineLicensePayload {
  readonly licenseId: string;
  readonly tenantId: string;
  readonly tier: LicenseTier;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly maxSeats: number;
  readonly maxPods: number;
  readonly environmentProfile: AirGapEnvironmentProfile;
}

export interface SignedOfflineLicense {
  readonly payload: OfflineLicensePayload;
  readonly algorithm: "fnv1a-keyed-128";
  readonly signature: string;
  readonly licenseKey: string;
}

export interface IssueLicenseInput {
  readonly tenantId: string;
  readonly tier: LicenseTier;
  readonly maxSeats: number;
  readonly maxPods: number;
  readonly environmentProfile: AirGapEnvironmentProfile;
  readonly validDays: number;
  readonly nowIso?: string;
}

export interface VerifyLicenseInput {
  readonly tenantId: string;
  readonly licenseKey: string;
  readonly requestedSeats?: number;
  readonly requestedPods?: number;
  readonly nowIso?: string;
}

export interface LicenseVerificationResult {
  readonly valid: boolean;
  readonly tenantId: string;
  readonly reason: string;
  readonly payload: OfflineLicensePayload | null;
}

export interface ReadinessChecklistItem {
  readonly id: string;
  readonly step: string;
  readonly estimatedMinutes: number;
  readonly required: boolean;
  readonly component: ReadinessComponent;
}

export interface HelmValuesManifest {
  readonly apiVersion: "v2";
  readonly chartName: "fmgmake-sovereign-airgap";
  readonly chartVersion: string;
  readonly tenantId: string;
  readonly namespace: string;
  readonly environmentProfile: AirGapEnvironmentProfile;
  readonly networkPolicy: {
    readonly defaultDenyEgress: true;
    readonly allowedCidrs: readonly string[];
    readonly externalTelemetryDisabled: true;
  };
  readonly imageRegistry: {
    readonly endpoint: string;
    readonly pullPolicy: "IfNotPresent";
    readonly airGapMirrored: true;
  };
  readonly llm: {
    readonly endpoint: string;
    readonly mode: "local-only";
  };
  readonly database: {
    readonly endpoint: string;
    readonly tlsMode: "require";
  };
  readonly spicedb: {
    readonly enabled: true;
    readonly offlineMode: true;
    readonly endpoint: string;
    readonly datastoreEngine: "postgres";
  };
  readonly r38Hook: {
    readonly enabled: true;
    readonly mode: "local-enforcer";
    readonly policyBundlePath: string;
    readonly failClosed: true;
  };
  readonly r08E2ee: {
    readonly enabled: true;
    readonly keyCustody: "customer-hsm-local";
    readonly cipherSuite: "AES-256-GCM";
    readonly externalKmsDisabled: true;
  };
  readonly license: {
    readonly licenseId: string;
    readonly tier: LicenseTier;
    readonly maxSeats: number;
    readonly maxPods: number;
    readonly expiresAt: string;
  };
}

export interface BuildAirGapBundleInput {
  readonly tenantId: string;
  readonly namespace: string;
  readonly environmentProfile: AirGapEnvironmentProfile;
  readonly endpoints: AirGapEndpointsConfig;
  readonly licenseKey: string;
  readonly allowedCidrs?: readonly string[];
  readonly chartVersion?: string;
  readonly nowIso?: string;
}

export interface AirGapBundleArtifact {
  readonly bundleId: string;
  readonly tenantId: string;
  readonly createdAt: string;
  readonly checksumAlgorithm: "fnv1a-128";
  readonly bundleChecksum: string;
  readonly estimatedDeployMinutes: number;
  readonly meetsThirtyMinuteTarget: boolean;
  readonly egressAudit: EgressAuditReport;
  readonly helmValues: HelmValuesManifest;
  readonly helmValuesYaml: string;
  readonly readinessChecklist: readonly ReadinessChecklistItem[];
}

export interface TenantAirGapInspection {
  readonly tenantId: string;
  readonly bundleCount: number;
  readonly bundles: readonly AirGapBundleArtifact[];
  readonly latestEgressAudit: EgressAuditReport | null;
  readonly activeLicenseCount: number;
}
