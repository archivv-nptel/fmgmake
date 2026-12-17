import { beforeEach, describe, expect, test } from "vitest";
import {
  COLD_BOOT_SLA_MS,
  SOVEREIGN_CLOUD_EVENT_TYPE,
  SOVEREIGN_TABLE_NAME,
  SovereignBundleService,
  SovereignError,
  SovereignReleaseRepository,
  computeDeterministicDigest,
  verifyAirGappedBundle,
} from "./index";
import type { AirGappedBundleInput, ClusterLiveState, RebacContext } from "./index";

const VALID_DIGEST_A = computeDeterministicDigest("oci-image-api-v1");
const VALID_DIGEST_B = computeDeterministicDigest("oci-image-worker-v1");
const VALID_CHART_DIGEST = computeDeterministicDigest("helm-chart-core-v1");

const ADMIN_TENANT_A: RebacContext = {
  tenantId: "tenant-alpha",
  actorId: "ops-alice",
  permissions: ["sovereign:read", "sovereign:write", "sovereign:reconcile", "sovereign:rollback"],
};

const READONLY_TENANT_A: RebacContext = {
  tenantId: "tenant-alpha",
  actorId: "auditor-bob",
  permissions: ["sovereign:read"],
};

const ADMIN_TENANT_B: RebacContext = {
  tenantId: "tenant-beta",
  actorId: "ops-charlie",
  permissions: ["sovereign:read", "sovereign:write", "sovereign:reconcile", "sovereign:rollback"],
};

function makeValidBundle(overrides?: Partial<AirGappedBundleInput>): AirGappedBundleInput {
  return {
    releaseVersion: "2026.12.1",
    clusterId: "gov-cluster-01",
    namespace: "sovereign-prod",
    internalRegistryHost: "registry.airgap.internal",
    gitCommitSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    images: [
      {
        name: "api-gateway",
        registry: "registry.airgap.internal:5000",
        repository: "fmgmake/api-gateway",
        tag: "v2026.12.1",
        digest: VALID_DIGEST_A,
      },
      {
        name: "reconciler-worker",
        registry: "registry.airgap.internal:5000",
        repository: "fmgmake/reconciler-worker",
        tag: "v2026.12.1",
        digest: VALID_DIGEST_B,
      },
    ],
    helmCharts: [
      {
        chartName: "fmgmake-core",
        version: "1.12.0",
        chartDigest: VALID_CHART_DIGEST,
        repositoryUrl: "oci://registry.airgap.internal:5000/charts",
      },
    ],
    egressEndpoints: ["https://registry.airgap.internal:5000/v2"],
    ...overrides,
  };
}

describe("deploy/sovereign R22-F31", () => {
  let repo: SovereignReleaseRepository;
  let tick: number;
  let service: SovereignBundleService;

  beforeEach(() => {
    repo = new SovereignReleaseRepository();
    tick = 0;
    service = new SovereignBundleService(repo, () => {
      tick += 1;
      return `2026-12-17T12:00:${String(tick).padStart(2, "0")}.000Z`;
    });
  });

  test("computes deterministic pure-TS sha256 digests with 64 hex chars", () => {
    const d1 = computeDeterministicDigest("sovereign-manifest-v1");
    const d2 = computeDeterministicDigest("sovereign-manifest-v1");
    const d3 = computeDeterministicDigest("sovereign-manifest-v2");
    expect(d1).toBe(d2);
    expect(d1).not.toBe(d3);
    expect(d1).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  test("registers a valid air-gapped Docker/Helm bundle into fmgmake_deployment_release_meta_f31", () => {
    const result = service.buildAndRegisterBundle(ADMIN_TENANT_A, makeValidBundle());
    expect(result.verification.valid).toBe(true);
    expect(result.verification.violations).toHaveLength(0);
    expect(result.release.tableName).toBe(SOVEREIGN_TABLE_NAME);
    expect(result.release.status).toBe("VERIFIED");
    expect(result.release.manifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.event.type).toBe(SOVEREIGN_CLOUD_EVENT_TYPE);
    expect(service.listReleases(ADMIN_TENANT_A)).toHaveLength(1);
  });

  test("produces identical manifest digest regardless of image ordering", () => {
    const bundleA = makeValidBundle();
    const reversedImages = [...bundleA.images].toReversed();
    const bundleB = makeValidBundle({ images: reversedImages });
    const resA = service.buildAndRegisterBundle(ADMIN_TENANT_A, bundleA);
    const resB = service.buildAndRegisterBundle(ADMIN_TENANT_A, bundleB);
    expect(resA.release.manifestDigest).toBe(resB.release.manifestDigest);
  });

  test("rejects mutable :latest tag in image tag field", () => {
    const badBundle = makeValidBundle({
      images: [
        {
          name: "api-gateway",
          registry: "registry.airgap.internal:5000",
          repository: "fmgmake/api-gateway",
          tag: "latest",
          digest: VALID_DIGEST_A,
        },
      ],
    });
    const verification = verifyAirGappedBundle(badBundle);
    expect(verification.valid).toBe(false);
    expect(verification.violations).toHaveLength(1);
    expect(verification.violations[0]?.code).toBe("LATEST_TAG_FORBIDDEN");
  });

  test("rejects :latest embedded directly in repository reference", () => {
    const badBundle = makeValidBundle({
      images: [
        {
          name: "api-gateway",
          registry: "registry.airgap.internal",
          repository: "fmgmake/api-gateway:latest",
          digest: VALID_DIGEST_A,
        },
      ],
    });
    expect(() => service.buildAndRegisterBundle(ADMIN_TENANT_A, badBundle)).toThrow(SovereignError);
    const verification = verifyAirGappedBundle(badBundle);
    expect(verification.violations.some((v) => v.code === "LATEST_TAG_FORBIDDEN")).toBe(true);
  });

  test("rejects missing or malformed OCI sha256 digest pins", () => {
    const badBundle = makeValidBundle({
      images: [
        {
          name: "api-gateway",
          registry: "registry.airgap.internal",
          repository: "fmgmake/api-gateway",
          tag: "v1.0.0",
          digest: "sha256:not-a-valid-hex-digest",
        },
      ],
    });
    const verification = verifyAirGappedBundle(badBundle);
    expect(verification.valid).toBe(false);
    expect(verification.violations[0]?.code).toBe("INVALID_OCI_DIGEST");
  });

  test("rejects external egress URLs and external Helm chart repositories", () => {
    const badBundle = makeValidBundle({
      helmCharts: [
        {
          chartName: "external-chart",
          version: "2.0.0",
          chartDigest: VALID_CHART_DIGEST,
          repositoryUrl: "https://charts.public-cloud.example.com/stable",
        },
      ],
      egressEndpoints: ["https://telemetry.external.example.org/ingest"],
    });
    const verification = verifyAirGappedBundle(badBundle);
    expect(verification.valid).toBe(false);
    expect(verification.violations).toHaveLength(2);
    expect(verification.violations.every((v) => v.code === "EXTERNAL_EGRESS_FORBIDDEN")).toBe(true);
  });

  test("rejects untrusted external OCI container registries", () => {
    const badBundle = makeValidBundle({
      images: [
        {
          name: "api-gateway",
          registry: "docker.io",
          repository: "library/nginx",
          tag: "1.27.0",
          digest: VALID_DIGEST_A,
        },
      ],
    });
    const verification = verifyAirGappedBundle(badBundle);
    expect(verification.valid).toBe(false);
    expect(verification.violations[0]?.code).toBe("UNTRUSTED_REGISTRY");
  });

  test("[SES-1] enforces ReBAC permissions and strict cross-tenant isolation", () => {
    expect(() => service.buildAndRegisterBundle(READONLY_TENANT_A, makeValidBundle())).toThrow(
      SovereignError
    );
    const created = service.buildAndRegisterBundle(ADMIN_TENANT_A, makeValidBundle());
    expect(service.listReleases(ADMIN_TENANT_B)).toHaveLength(0);
    expect(() => service.getRelease(ADMIN_TENANT_B, created.release.releaseId)).toThrow(SovereignError);
  });

  test("detects image, Helm chart, and manifest drift against live cluster state", () => {
    const created = service.buildAndRegisterBundle(ADMIN_TENANT_A, makeValidBundle());
    const driftedState: ClusterLiveState = {
      clusterId: "gov-cluster-01",
      namespace: "sovereign-prod",
      activeReleaseVersion: "2026.11.0",
      activeManifestDigest: computeDeterministicDigest("old-manifest"),
      runningImageDigests: {
        "api-gateway": computeDeterministicDigest("stale-api-image"),
        "reconciler-worker": VALID_DIGEST_B,
      },
      installedChartVersions: {
        "fmgmake-core": "1.11.0",
      },
    };
    const report = service.detectClusterDrift(ADMIN_TENANT_A, created.release.releaseId, driftedState);
    expect(report.drifted).toBe(true);
    expect(report.items).toHaveLength(3);
  });

  test("reports zero drift when cluster live state matches registered release", () => {
    const created = service.buildAndRegisterBundle(ADMIN_TENANT_A, makeValidBundle());
    const syncedState: ClusterLiveState = {
      clusterId: "gov-cluster-01",
      namespace: "sovereign-prod",
      activeReleaseVersion: "2026.12.1",
      activeManifestDigest: created.release.manifestDigest,
      runningImageDigests: {
        "api-gateway": VALID_DIGEST_A,
        "reconciler-worker": VALID_DIGEST_B,
      },
      installedChartVersions: {
        "fmgmake-core": "1.12.0",
      },
    };
    const report = service.detectClusterDrift(ADMIN_TENANT_A, created.release.releaseId, syncedState);
    expect(report.drifted).toBe(false);
    expect(report.items).toHaveLength(0);
  });

  test("[SES-3] reconciles release, promotes LKG, and emits CloudEvent", () => {
    const created = service.buildAndRegisterBundle(ADMIN_TENANT_A, makeValidBundle());
    const liveState: ClusterLiveState = {
      clusterId: "gov-cluster-01",
      namespace: "sovereign-prod",
      activeReleaseVersion: "2026.11.0",
      activeManifestDigest: computeDeterministicDigest("old"),
      runningImageDigests: {},
      installedChartVersions: {},
    };
    const reconciled = service.reconcileRelease(ADMIN_TENANT_A, {
      releaseId: created.release.releaseId,
      liveState,
      bootDurationMs: 42_500,
    });
    expect(reconciled.status).toBe("RECONCILED");
    expect(reconciled.slaCompliant).toBe(true);
    expect(reconciled.rollbackPlan).toBeNull();
    expect(reconciled.steps).toHaveLength(4);
    expect(reconciled.event.type).toBe(SOVEREIGN_CLOUD_EVENT_TYPE);
    const updated = service.getRelease(ADMIN_TENANT_A, created.release.releaseId);
    expect(updated.lastKnownGood).toBe(true);
    expect(service.listCloudEvents(ADMIN_TENANT_A)).toHaveLength(2);
  });

  test("[SES-2] falls back to last-known-good rollback plan when reconciliation fails", () => {
    const v1 = service.buildAndRegisterBundle(
      ADMIN_TENANT_A,
      makeValidBundle({ releaseVersion: "2026.12.1" })
    );
    const liveState: ClusterLiveState = {
      clusterId: "gov-cluster-01",
      namespace: "sovereign-prod",
      activeReleaseVersion: "2026.12.1",
      activeManifestDigest: v1.release.manifestDigest,
      runningImageDigests: {
        "api-gateway": VALID_DIGEST_A,
        "reconciler-worker": VALID_DIGEST_B,
      },
      installedChartVersions: { "fmgmake-core": "1.12.0" },
    };
    service.reconcileRelease(ADMIN_TENANT_A, {
      releaseId: v1.release.releaseId,
      liveState,
      bootDurationMs: 35_000,
    });

    const v2 = service.buildAndRegisterBundle(
      ADMIN_TENANT_A,
      makeValidBundle({ releaseVersion: "2026.12.2" })
    );
    const failed = service.reconcileRelease(ADMIN_TENANT_A, {
      releaseId: v2.release.releaseId,
      liveState,
      simulateFailure: true,
      bootDurationMs: 55_000,
    });
    expect(failed.status).toBe("ROLLED_BACK");
    expect(failed.rollbackPlan?.triggered).toBe(true);
    expect(failed.rollbackPlan?.targetReleaseId).toBe(v1.release.releaseId);
    expect(failed.rollbackPlan?.steps).toHaveLength(2);
  });

  test("tracks < 90s cold cluster boot SLA compliance and violations", () => {
    const r1 = service.buildAndRegisterBundle(ADMIN_TENANT_A, makeValidBundle());
    const liveState: ClusterLiveState = {
      clusterId: "gov-cluster-01",
      namespace: "sovereign-prod",
      activeReleaseVersion: "2026.12.1",
      activeManifestDigest: r1.release.manifestDigest,
      runningImageDigests: {
        "api-gateway": VALID_DIGEST_A,
        "reconciler-worker": VALID_DIGEST_B,
      },
      installedChartVersions: { "fmgmake-core": "1.12.0" },
    };
    service.reconcileRelease(ADMIN_TENANT_A, {
      releaseId: r1.release.releaseId,
      liveState,
      bootDurationMs: 60_000,
    });
    service.reconcileRelease(ADMIN_TENANT_A, {
      releaseId: r1.release.releaseId,
      liveState,
      bootDurationMs: 95_000,
    });
    const summary = service.getSlaSummary(ADMIN_TENANT_A, "gov-cluster-01");
    expect(summary.thresholdMs).toBe(COLD_BOOT_SLA_MS);
    expect(summary.totalBoots).toBe(2);
    expect(summary.compliantBoots).toBe(1);
    expect(summary.violationCount).toBe(1);
    expect(summary.complianceRatePct).toBe(50);
    expect(summary.maxBootDurationMs).toBe(95_000);
    expect(summary.avgBootDurationMs).toBe(77_500);
  });
});
