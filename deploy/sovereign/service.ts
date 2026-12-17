import { SovereignReleaseRepository, computeDeterministicDigest } from "./repository";
import {
  COLD_BOOT_SLA_MS,
  SOVEREIGN_CLOUD_EVENT_SOURCE,
  SOVEREIGN_CLOUD_EVENT_TYPE,
  SOVEREIGN_TABLE_NAME,
} from "./types";
import type {
  AirGappedBundleInput,
  BuildBundleResult,
  BundleVerificationResult,
  ClusterLiveState,
  DeploymentReleaseMetaRecord,
  DriftItem,
  DriftReport,
  HelmChartSpec,
  OciImagePin,
  RebacContext,
  ReconcileRequestInput,
  ReconciliationResult,
  ReconciliationStep,
  RollbackPlan,
  SlaBootSample,
  SlaSummary,
  SovereignCloudEvent,
  SovereignPermission,
  VerificationViolation,
} from "./types";

const SHA256_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const LOCAL_SUFFIXES = [".internal", ".local", ".corp", ".lan"] as const;

export class SovereignError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  public constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "SovereignError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function assertPermission(ctx: RebacContext, required: SovereignPermission): void {
  if (!ctx.tenantId.trim() || !ctx.actorId.trim()) {
    throw new SovereignError(
      "INVALID_REBAC_CONTEXT",
      "Tenant ID and actor ID are required for ReBAC isolation.",
      401
    );
  }
  if (!ctx.permissions.includes(required)) {
    throw new SovereignError(
      "FORBIDDEN_TENANT_ACCESS",
      `Actor ${ctx.actorId} lacks required permission ${required}.`,
      403
    );
  }
}

function extractHost(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().toLowerCase();
  if (trimmed.startsWith("file://")) {
    return "localhost";
  }
  const withoutScheme = trimmed.replace(/^[a-z0-9+.-]+:\/\//, "");
  const hostPort = withoutScheme.split("/")[0] ?? "";
  return hostPort.split(":")[0] ?? "";
}

function isPrivateOrLocalHost(host: string, internalRegistryHost: string): boolean {
  const normalizedInternal = extractHost(internalRegistryHost);
  if (!host) {
    return false;
  }
  if (host === normalizedInternal || host === "localhost" || host === "127.0.0.1") {
    return true;
  }
  if (host.startsWith("10.") || host.startsWith("192.168.")) {
    return true;
  }
  return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function hasLatestTag(img: OciImagePin): boolean {
  if (img.tag !== undefined && img.tag.trim().toLowerCase() === "latest") {
    return true;
  }
  return img.repository.trim().toLowerCase().endsWith(":latest");
}

function validateImagePin(img: OciImagePin, internalRegistryHost: string): readonly VerificationViolation[] {
  const violations: VerificationViolation[] = [];
  if (hasLatestTag(img)) {
    violations.push({
      code: "LATEST_TAG_FORBIDDEN",
      target: img.name,
      message: `Image "${img.name}" uses forbidden mutable :latest tag.`,
    });
  }
  if (!SHA256_DIGEST_PATTERN.test(img.digest)) {
    violations.push({
      code: "INVALID_OCI_DIGEST",
      target: img.name,
      message: `Image "${img.name}" must pin a valid sha256 OCI digest.`,
    });
  }
  const registryHost = extractHost(img.registry);
  if (!isPrivateOrLocalHost(registryHost, internalRegistryHost)) {
    violations.push({
      code: "UNTRUSTED_REGISTRY",
      target: img.registry,
      message: `Registry "${img.registry}" is outside the air-gapped sovereign boundary.`,
    });
  }
  return violations;
}

function validateHelmChart(
  chart: HelmChartSpec,
  internalRegistryHost: string
): readonly VerificationViolation[] {
  const violations: VerificationViolation[] = [];
  if (!SHA256_DIGEST_PATTERN.test(chart.chartDigest)) {
    violations.push({
      code: "INVALID_OCI_DIGEST",
      target: chart.chartName,
      message: `Helm chart "${chart.chartName}" must pin a valid sha256 digest.`,
    });
  }
  const repoHost = extractHost(chart.repositoryUrl);
  if (!isPrivateOrLocalHost(repoHost, internalRegistryHost)) {
    violations.push({
      code: "EXTERNAL_EGRESS_FORBIDDEN",
      target: chart.repositoryUrl,
      message: `Helm repository "${chart.repositoryUrl}" requires forbidden external egress.`,
    });
  }
  return violations;
}

function validateEgressEndpoints(
  endpoints: readonly string[] | undefined,
  internalRegistryHost: string
): readonly VerificationViolation[] {
  if (!endpoints) {
    return [];
  }
  const violations: VerificationViolation[] = [];
  for (const endpoint of endpoints) {
    const host = extractHost(endpoint);
    if (!isPrivateOrLocalHost(host, internalRegistryHost)) {
      violations.push({
        code: "EXTERNAL_EGRESS_FORBIDDEN",
        target: endpoint,
        message: `Endpoint "${endpoint}" violates air-gapped zero-egress policy.`,
      });
    }
  }
  return violations;
}

export function verifyAirGappedBundle(input: AirGappedBundleInput): BundleVerificationResult {
  const violations: VerificationViolation[] = [];
  if (input.images.length === 0) {
    violations.push({
      code: "EMPTY_MANIFEST_IMAGES",
      target: input.releaseVersion,
      message: "Air-gapped bundle must declare at least one digest-pinned OCI image.",
    });
  }
  for (const img of input.images) {
    violations.push(...validateImagePin(img, input.internalRegistryHost));
  }
  for (const chart of input.helmCharts) {
    violations.push(...validateHelmChart(chart, input.internalRegistryHost));
  }
  violations.push(...validateEgressEndpoints(input.egressEndpoints, input.internalRegistryHost));
  return {
    valid: violations.length === 0,
    violations,
    verifiedImageCount: input.images.length,
    verifiedChartCount: input.helmCharts.length,
  };
}

function buildManifestDigest(input: AirGappedBundleInput): string {
  const sortedImages = input.images
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((img) => `${img.name}|${img.registry}|${img.repository}|${img.digest}`);
  const sortedCharts = input.helmCharts
    .toSorted((a, b) => a.chartName.localeCompare(b.chartName))
    .map((chart) => `${chart.chartName}|${chart.version}|${chart.chartDigest}|${chart.repositoryUrl}`);
  const canonicalPayload = JSON.stringify({
    releaseVersion: input.releaseVersion,
    clusterId: input.clusterId,
    namespace: input.namespace,
    internalRegistryHost: input.internalRegistryHost,
    gitCommitSha: input.gitCommitSha,
    images: sortedImages,
    helmCharts: sortedCharts,
  });
  return computeDeterministicDigest(canonicalPayload);
}

function detectImageDrifts(
  release: DeploymentReleaseMetaRecord,
  liveState: ClusterLiveState
): readonly DriftItem[] {
  const items: DriftItem[] = [];
  for (const img of release.images) {
    const runningDigest = liveState.runningImageDigests[img.name] ?? "missing";
    if (runningDigest !== img.digest) {
      items.push({
        resourceType: "image",
        name: img.name,
        expected: img.digest,
        actual: runningDigest,
        severity: "critical",
      });
    }
  }
  return items;
}

function detectChartDrifts(
  release: DeploymentReleaseMetaRecord,
  liveState: ClusterLiveState
): readonly DriftItem[] {
  const items: DriftItem[] = [];
  for (const chart of release.helmCharts) {
    const installed = liveState.installedChartVersions[chart.chartName] ?? "missing";
    if (installed !== chart.version) {
      items.push({
        resourceType: "helm_chart",
        name: chart.chartName,
        expected: chart.version,
        actual: installed,
        severity: "warning",
      });
    }
  }
  return items;
}

function buildDriftReport(
  release: DeploymentReleaseMetaRecord,
  liveState: ClusterLiveState,
  detectedAt: string
): DriftReport {
  const items: DriftItem[] = [
    ...detectImageDrifts(release, liveState),
    ...detectChartDrifts(release, liveState),
  ];
  if (liveState.activeManifestDigest !== release.manifestDigest) {
    items.push({
      resourceType: "manifest",
      name: release.releaseVersion,
      expected: release.manifestDigest,
      actual: liveState.activeManifestDigest,
      severity: "critical",
    });
  }
  return {
    clusterId: release.clusterId,
    namespace: release.namespace,
    releaseId: release.releaseId,
    drifted: items.length > 0,
    items,
    detectedAt,
  };
}

function buildReconciliationSteps(release: DeploymentReleaseMetaRecord): readonly ReconciliationStep[] {
  const steps: ReconciliationStep[] = [];
  let order = 1;
  for (const img of release.images.toSorted((a, b) => a.name.localeCompare(b.name))) {
    steps.push({
      order,
      action: "pull_local_oci",
      target: `${img.registry}/${img.repository}`,
      digest: img.digest,
    });
    order += 1;
  }
  for (const chart of release.helmCharts.toSorted((a, b) => a.chartName.localeCompare(b.chartName))) {
    steps.push({
      order,
      action: "apply_helm_chart",
      target: `${chart.chartName}@${chart.version}`,
      digest: chart.chartDigest,
    });
    order += 1;
  }
  steps.push({
    order,
    action: "verify_health",
    target: `${release.clusterId}/${release.namespace}`,
    digest: release.manifestDigest,
  });
  return steps;
}

function buildRollbackPlan(reason: string, lkg: DeploymentReleaseMetaRecord | undefined): RollbackPlan {
  if (!lkg) {
    return {
      triggered: true,
      reason,
      targetReleaseId: null,
      targetReleaseVersion: null,
      targetManifestDigest: null,
      steps: [],
    };
  }
  return {
    triggered: true,
    reason,
    targetReleaseId: lkg.releaseId,
    targetReleaseVersion: lkg.releaseVersion,
    targetManifestDigest: lkg.manifestDigest,
    steps: [
      {
        order: 1,
        action: "rollback_to_lkg",
        target: `${lkg.clusterId}/${lkg.namespace}@${lkg.releaseVersion}`,
        digest: lkg.manifestDigest,
      },
      {
        order: 2,
        action: "verify_health",
        target: `${lkg.clusterId}/${lkg.namespace}`,
        digest: lkg.manifestDigest,
      },
    ],
  };
}

export class SovereignBundleService {
  private readonly repo: SovereignReleaseRepository;
  private readonly now: () => string;
  private sequence = 0;

  public constructor(repository?: SovereignReleaseRepository, clock?: () => string) {
    this.repo = repository ?? new SovereignReleaseRepository();
    this.now = clock ?? (() => new Date().toISOString());
  }

  private nextId(prefix: string, seed: string): string {
    this.sequence += 1;
    const shortHash = computeDeterministicDigest(`${prefix}:${seed}:${this.sequence}`).slice(7, 19);
    return `${prefix}_${shortHash}`;
  }

  private emitEvent(
    tenantId: string,
    subject: string,
    data: Readonly<Record<string, unknown>>,
    timestamp: string
  ): SovereignCloudEvent {
    const event: SovereignCloudEvent = {
      specversion: "1.0",
      id: this.nextId("evt", `${tenantId}:${subject}:${timestamp}`),
      source: SOVEREIGN_CLOUD_EVENT_SOURCE,
      type: SOVEREIGN_CLOUD_EVENT_TYPE,
      time: timestamp,
      subject,
      tenantid: tenantId,
      datacontenttype: "application/json",
      data,
    };
    return this.repo.recordCloudEvent(event);
  }

  public verifyBundle(ctx: RebacContext, input: AirGappedBundleInput): BundleVerificationResult {
    assertPermission(ctx, "sovereign:read");
    return verifyAirGappedBundle(input);
  }

  public buildAndRegisterBundle(ctx: RebacContext, input: AirGappedBundleInput): BuildBundleResult {
    assertPermission(ctx, "sovereign:write");
    const verification = verifyAirGappedBundle(input);
    if (!verification.valid) {
      throw new SovereignError(
        "BUNDLE_VERIFICATION_FAILED",
        `Bundle verification failed with ${verification.violations.length} violation(s).`,
        422
      );
    }
    const timestamp = this.now();
    const manifestDigest = buildManifestDigest(input);
    const releaseId = input.releaseId?.trim() || this.nextId("rel", `${ctx.tenantId}:${manifestDigest}`);
    const release: DeploymentReleaseMetaRecord = {
      tableName: SOVEREIGN_TABLE_NAME,
      releaseId,
      tenantId: ctx.tenantId,
      clusterId: input.clusterId,
      namespace: input.namespace,
      releaseVersion: input.releaseVersion,
      gitCommitSha: input.gitCommitSha,
      internalRegistryHost: input.internalRegistryHost,
      manifestDigest,
      images: input.images,
      helmCharts: input.helmCharts,
      status: "VERIFIED",
      lastKnownGood: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      createdBy: ctx.actorId,
    };
    this.repo.saveRelease(release);
    const event = this.emitEvent(
      ctx.tenantId,
      `release/${release.releaseId}`,
      {
        action: "bundle_registered",
        releaseId: release.releaseId,
        releaseVersion: release.releaseVersion,
        manifestDigest: release.manifestDigest,
        tableName: SOVEREIGN_TABLE_NAME,
      },
      timestamp
    );
    return { release, verification, event };
  }

  public listReleases(ctx: RebacContext, clusterId?: string): readonly DeploymentReleaseMetaRecord[] {
    assertPermission(ctx, "sovereign:read");
    return this.repo.listReleases(ctx.tenantId, clusterId);
  }

  public getRelease(ctx: RebacContext, releaseId: string): DeploymentReleaseMetaRecord {
    assertPermission(ctx, "sovereign:read");
    const record = this.repo.getReleaseById(ctx.tenantId, releaseId);
    if (!record) {
      throw new SovereignError(
        "RELEASE_NOT_FOUND",
        `Release ${releaseId} was not found for tenant ${ctx.tenantId}.`,
        404
      );
    }
    return record;
  }

  public detectClusterDrift(ctx: RebacContext, releaseId: string, liveState: ClusterLiveState): DriftReport {
    assertPermission(ctx, "sovereign:read");
    const release = this.getRelease(ctx, releaseId);
    return buildDriftReport(release, liveState, this.now());
  }

  public reconcileRelease(ctx: RebacContext, input: ReconcileRequestInput): ReconciliationResult {
    assertPermission(ctx, "sovereign:reconcile");
    if (input.bootDurationMs < 0) {
      throw new SovereignError("INVALID_INPUT", "bootDurationMs must be a non-negative number.", 400);
    }
    const release = this.getRelease(ctx, input.releaseId);
    const timestamp = this.now();
    const driftReport = buildDriftReport(release, input.liveState, timestamp);
    const steps = buildReconciliationSteps(release);
    const slaCompliant = input.bootDurationMs < COLD_BOOT_SLA_MS;
    const sample: SlaBootSample = {
      sampleId: this.nextId("sla", `${release.releaseId}:${input.bootDurationMs}`),
      tenantId: ctx.tenantId,
      clusterId: release.clusterId,
      releaseId: release.releaseId,
      bootDurationMs: input.bootDurationMs,
      thresholdMs: COLD_BOOT_SLA_MS,
      compliant: slaCompliant,
      recordedAt: timestamp,
    };
    this.repo.recordBootSample(sample);

    if (input.simulateFailure) {
      return this.handleReconciliationFailure(
        ctx,
        release,
        driftReport,
        steps,
        input.bootDurationMs,
        slaCompliant,
        timestamp
      );
    }

    this.repo.updateReleaseStatus(ctx.tenantId, release.releaseId, "RECONCILED", true, timestamp);
    const event = this.emitEvent(
      ctx.tenantId,
      `reconcile/${release.releaseId}`,
      {
        action: "reconciliation_succeeded",
        releaseId: release.releaseId,
        drifted: driftReport.drifted,
        bootDurationMs: input.bootDurationMs,
        slaCompliant,
      },
      timestamp
    );
    return {
      planId: this.nextId("plan", `${release.releaseId}:${timestamp}`),
      releaseId: release.releaseId,
      tenantId: ctx.tenantId,
      status: "RECONCILED",
      driftReport,
      steps,
      rollbackPlan: null,
      bootDurationMs: input.bootDurationMs,
      slaCompliant,
      event,
    };
  }

  private handleReconciliationFailure(
    ctx: RebacContext,
    release: DeploymentReleaseMetaRecord,
    driftReport: DriftReport,
    steps: readonly ReconciliationStep[],
    bootDurationMs: number,
    slaCompliant: boolean,
    timestamp: string
  ): ReconciliationResult {
    const lkg = this.repo.findLastKnownGood(
      ctx.tenantId,
      release.clusterId,
      release.namespace,
      release.releaseId
    );
    const rollbackPlan = buildRollbackPlan(
      `Reconciliation failed for release ${release.releaseId}; invoking LKG fallback.`,
      lkg
    );
    const finalStatus = lkg ? "ROLLED_BACK" : "FAILED";
    this.repo.updateReleaseStatus(ctx.tenantId, release.releaseId, finalStatus, false, timestamp);
    const event = this.emitEvent(
      ctx.tenantId,
      `rollback/${release.releaseId}`,
      {
        action: lkg ? "rollback_to_lkg_triggered" : "reconciliation_failed_no_lkg",
        releaseId: release.releaseId,
        targetReleaseId: rollbackPlan.targetReleaseId,
        bootDurationMs,
        slaCompliant,
      },
      timestamp
    );
    return {
      planId: this.nextId("plan", `${release.releaseId}:rollback:${timestamp}`),
      releaseId: release.releaseId,
      tenantId: ctx.tenantId,
      status: finalStatus,
      driftReport,
      steps,
      rollbackPlan,
      bootDurationMs,
      slaCompliant,
      event,
    };
  }

  public getSlaSummary(ctx: RebacContext, clusterId?: string): SlaSummary {
    assertPermission(ctx, "sovereign:read");
    const samples = this.repo.listBootSamples(ctx.tenantId, clusterId);
    if (samples.length === 0) {
      return {
        thresholdMs: COLD_BOOT_SLA_MS,
        totalBoots: 0,
        compliantBoots: 0,
        violationCount: 0,
        complianceRatePct: 100,
        maxBootDurationMs: 0,
        avgBootDurationMs: 0,
      };
    }
    let compliantBoots = 0;
    let totalDuration = 0;
    let maxBootDurationMs = 0;
    for (const sample of samples) {
      if (sample.compliant) {
        compliantBoots += 1;
      }
      totalDuration += sample.bootDurationMs;
      if (sample.bootDurationMs > maxBootDurationMs) {
        maxBootDurationMs = sample.bootDurationMs;
      }
    }
    const totalBoots = samples.length;
    const violationCount = totalBoots - compliantBoots;
    return {
      thresholdMs: COLD_BOOT_SLA_MS,
      totalBoots,
      compliantBoots,
      violationCount,
      complianceRatePct: Math.round((compliantBoots / totalBoots) * 10_000) / 100,
      maxBootDurationMs,
      avgBootDurationMs: Math.round(totalDuration / totalBoots),
    };
  }

  public listCloudEvents(ctx: RebacContext): readonly SovereignCloudEvent[] {
    assertPermission(ctx, "sovereign:read");
    return this.repo.listCloudEvents(ctx.tenantId);
  }
}
