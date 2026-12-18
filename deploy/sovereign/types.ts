export const SOVEREIGN_FEATURE_ID = "R22-F31";
export const SOVEREIGN_OWNER = "R22";
export const SOVEREIGN_DEPS = ["R38"] as const;
export const SOVEREIGN_OWNERSHIP_TIER = "Core-Unique";
export const SOVEREIGN_API_CONTRACT = "internal.core.v1";
export const SOVEREIGN_OWNERSHIP_ROLE = "CANONICAL-OWNER";
export const SOVEREIGN_TABLE_NAME = "fmgmake_deployment_release_meta_f31";
export const SOVEREIGN_CLOUD_EVENT_TYPE = "com.meridian.r22.air_gapped_sovereign_docker_helm_bundle.v1";
export const SOVEREIGN_CLOUD_EVENT_SOURCE = "/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle";
export const COLD_BOOT_SLA_MS = 90_000;

export type SovereignPermission =
  | "sovereign:read"
  | "sovereign:write"
  | "sovereign:reconcile"
  | "sovereign:rollback";

export interface RebacContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly permissions: readonly SovereignPermission[];
}

export interface OciImagePin {
  readonly name: string;
  readonly registry: string;
  readonly repository: string;
  readonly tag?: string;
  readonly digest: string;
}

export interface HelmChartSpec {
  readonly chartName: string;
  readonly version: string;
  readonly chartDigest: string;
  readonly valuesHash?: string;
  readonly repositoryUrl: string;
}

export interface AirGappedBundleInput {
  readonly releaseId?: string;
  readonly releaseVersion: string;
  readonly clusterId: string;
  readonly namespace: string;
  readonly internalRegistryHost: string;
  readonly images: readonly OciImagePin[];
  readonly helmCharts: readonly HelmChartSpec[];
  readonly egressEndpoints?: readonly string[];
  readonly gitCommitSha: string;
}

export type ViolationCode =
  | "LATEST_TAG_FORBIDDEN"
  | "INVALID_OCI_DIGEST"
  | "EXTERNAL_EGRESS_FORBIDDEN"
  | "UNTRUSTED_REGISTRY"
  | "EMPTY_MANIFEST_IMAGES";

export interface VerificationViolation {
  readonly code: ViolationCode;
  readonly target: string;
  readonly message: string;
}

export interface BundleVerificationResult {
  readonly valid: boolean;
  readonly violations: readonly VerificationViolation[];
  readonly verifiedImageCount: number;
  readonly verifiedChartCount: number;
}

export type ReleaseStatus = "PENDING" | "VERIFIED" | "RECONCILED" | "DRIFTED" | "FAILED" | "ROLLED_BACK";

export interface DeploymentReleaseMetaRecord {
  readonly tableName: typeof SOVEREIGN_TABLE_NAME;
  readonly releaseId: string;
  readonly tenantId: string;
  readonly clusterId: string;
  readonly namespace: string;
  readonly releaseVersion: string;
  readonly gitCommitSha: string;
  readonly internalRegistryHost: string;
  readonly manifestDigest: string;
  readonly images: readonly OciImagePin[];
  readonly helmCharts: readonly HelmChartSpec[];
  readonly status: ReleaseStatus;
  readonly lastKnownGood: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: string;
}

export interface ClusterLiveState {
  readonly clusterId: string;
  readonly namespace: string;
  readonly activeReleaseVersion: string;
  readonly activeManifestDigest: string;
  readonly runningImageDigests: Readonly<Record<string, string>>;
  readonly installedChartVersions: Readonly<Record<string, string>>;
}

export interface DriftItem {
  readonly resourceType: "image" | "helm_chart" | "manifest";
  readonly name: string;
  readonly expected: string;
  readonly actual: string;
  readonly severity: "critical" | "warning";
}

export interface DriftReport {
  readonly clusterId: string;
  readonly namespace: string;
  readonly releaseId: string;
  readonly drifted: boolean;
  readonly items: readonly DriftItem[];
  readonly detectedAt: string;
}

export type ReconciliationAction =
  | "pull_local_oci"
  | "apply_helm_chart"
  | "verify_health"
  | "rollback_to_lkg";

export interface ReconciliationStep {
  readonly order: number;
  readonly action: ReconciliationAction;
  readonly target: string;
  readonly digest: string;
}

export interface RollbackPlan {
  readonly triggered: boolean;
  readonly reason: string;
  readonly targetReleaseId: string | null;
  readonly targetReleaseVersion: string | null;
  readonly targetManifestDigest: string | null;
  readonly steps: readonly ReconciliationStep[];
}

export interface SovereignCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof SOVEREIGN_CLOUD_EVENT_SOURCE;
  readonly type: typeof SOVEREIGN_CLOUD_EVENT_TYPE;
  readonly time: string;
  readonly subject: string;
  readonly tenantid: string;
  readonly datacontenttype: "application/json";
  readonly data: Readonly<Record<string, unknown>>;
}

export interface ReconciliationResult {
  readonly planId: string;
  readonly releaseId: string;
  readonly tenantId: string;
  readonly status: "RECONCILED" | "ROLLED_BACK" | "FAILED";
  readonly driftReport: DriftReport;
  readonly steps: readonly ReconciliationStep[];
  readonly rollbackPlan: RollbackPlan | null;
  readonly bootDurationMs: number;
  readonly slaCompliant: boolean;
  readonly event: SovereignCloudEvent;
}

export interface SlaBootSample {
  readonly sampleId: string;
  readonly tenantId: string;
  readonly clusterId: string;
  readonly releaseId: string;
  readonly bootDurationMs: number;
  readonly thresholdMs: number;
  readonly compliant: boolean;
  readonly recordedAt: string;
}

export interface SlaSummary {
  readonly thresholdMs: number;
  readonly totalBoots: number;
  readonly compliantBoots: number;
  readonly violationCount: number;
  readonly complianceRatePct: number;
  readonly maxBootDurationMs: number;
  readonly avgBootDurationMs: number;
}

export interface ReconcileRequestInput {
  readonly releaseId: string;
  readonly liveState: ClusterLiveState;
  readonly simulateFailure?: boolean;
  readonly bootDurationMs: number;
}

export interface BuildBundleResult {
  readonly release: DeploymentReleaseMetaRecord;
  readonly verification: BundleVerificationResult;
  readonly event: SovereignCloudEvent;
}
