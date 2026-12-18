import { describe, expect, test } from "vitest";
import {
  type AirGapEndpointsConfig,
  createSovereignAirGapBundleService,
  validateAirGapEndpoints,
} from "./index";

const VALID_AIRGAP_ENDPOINTS: AirGapEndpointsConfig = {
  llmEndpoint: "https://vllm.ai-core.svc.cluster.local:8443",
  databaseEndpoint: "postgresql://10.24.0.15:5432/fmgmake",
  spicedbEndpoint: "grpcs://spicedb.authz.svc.cluster.local:50051",
  telemetryEndpoint: null,
  telemetryEnabled: false,
  imageRegistryEndpoint: "registry.internal.local:5000/fmgmake",
};

describe("SovereignAirGapBundleService (R22-F74)", () => {
  test("passes zero-egress validation when all endpoints are internal and telemetry is disabled", () => {
    const report = validateAirGapEndpoints(
      "tenant-hospital-a",
      VALID_AIRGAP_ENDPOINTS,
      "2026-12-18T10:00:00.000Z"
    );

    expect(report.passed).toBe(true);
    expect(report.violations).toHaveLength(0);
    expect(report.checkedEndpoints).toBe(5);
    expect(report.tenantId).toBe("tenant-hospital-a");
  });

  test("rejects public endpoints and enabled external telemetry during zero-egress audit", () => {
    const report = validateAirGapEndpoints(
      "tenant-defense-b",
      {
        llmEndpoint: "https://api.openai.com/v1",
        databaseEndpoint: "postgresql://192.168.10.20:5432/db",
        spicedbEndpoint: "grpcs://spicedb.public-cloud.example.com:50051",
        telemetryEndpoint: "https://telemetry.vendor.io/ingest",
        telemetryEnabled: true,
        imageRegistryEndpoint: "docker.io/library/fmgmake",
      },
      "2026-12-18T10:00:00.000Z"
    );

    expect(report.passed).toBe(false);
    expect(report.violations.map((v) => v.endpointKind)).toEqual([
      "imageRegistry",
      "llm",
      "spicedb",
      "telemetry",
    ]);
  });

  test("issues and verifies pure-TS FNV-1a offline license keys with expiry and quota checks", () => {
    const service = createSovereignAirGapBundleService("test-secret-01");
    const issued = service.issueOfflineLicense({
      tenantId: "tenant-gov-1",
      tier: "sovereign-defense",
      maxSeats: 250,
      maxPods: 40,
      environmentProfile: "defense",
      validDays: 90,
      nowIso: "2026-12-01T00:00:00.000Z",
    });

    expect(issued.algorithm).toBe("fnv1a-keyed-128");
    expect(issued.signature).toMatch(/^[0-9a-f]{32}$/);

    const ok = service.verifyOfflineLicense({
      tenantId: "tenant-gov-1",
      licenseKey: issued.licenseKey,
      requestedSeats: 100,
      requestedPods: 20,
      nowIso: "2026-12-18T00:00:00.000Z",
    });
    expect(ok.valid).toBe(true);
    expect(ok.payload?.tier).toBe("sovereign-defense");

    const overSeats = service.verifyOfflineLicense({
      tenantId: "tenant-gov-1",
      licenseKey: issued.licenseKey,
      requestedSeats: 300,
      nowIso: "2026-12-18T00:00:00.000Z",
    });
    expect(overSeats.valid).toBe(false);
    expect(overSeats.reason).toContain("exceed license limit");

    const expired = service.verifyOfflineLicense({
      tenantId: "tenant-gov-1",
      licenseKey: issued.licenseKey,
      nowIso: "2027-06-01T00:00:00.000Z",
    });
    expect(expired.valid).toBe(false);
    expect(expired.reason).toContain("expired");
  });

  test("rejects tampered signatures and cross-tenant offline license keys", () => {
    const service = createSovereignAirGapBundleService("test-secret-02");
    const issued = service.issueOfflineLicense({
      tenantId: "tenant-alpha",
      tier: "sovereign-clinical",
      maxSeats: 100,
      maxPods: 16,
      environmentProfile: "hospital",
      validDays: 365,
      nowIso: "2026-12-01T00:00:00.000Z",
    });

    const crossTenant = service.verifyOfflineLicense({
      tenantId: "tenant-beta",
      licenseKey: issued.licenseKey,
      nowIso: "2026-12-18T00:00:00.000Z",
    });
    expect(crossTenant.valid).toBe(false);
    expect(crossTenant.reason).toContain("tenant mismatch");

    const tamperedKey = `${issued.licenseKey.slice(0, -4)}ffff`;
    const tampered = service.verifyOfflineLicense({
      tenantId: "tenant-alpha",
      licenseKey: tamperedKey,
      nowIso: "2026-12-18T00:00:00.000Z",
    });
    expect(tampered.valid).toBe(false);
    expect(tampered.reason).toContain("signature verification failed");
  });

  test("generates deterministic Helm manifest with SpiceDB, R38 hook, R08 E2EE, checksum, and <30m checklist", () => {
    const service = createSovereignAirGapBundleService("test-secret-03");
    const license = service.issueOfflineLicense({
      tenantId: "tenant-med-9",
      tier: "sovereign-clinical",
      maxSeats: 500,
      maxPods: 64,
      environmentProfile: "hospital",
      validDays: 180,
      nowIso: "2026-12-01T00:00:00.000Z",
    });

    const bundleA = service.buildAirGapBundle({
      tenantId: "tenant-med-9",
      namespace: "sovereign-hospital",
      environmentProfile: "hospital",
      endpoints: VALID_AIRGAP_ENDPOINTS,
      licenseKey: license.licenseKey,
      allowedCidrs: ["192.168.0.0/16", "10.0.0.0/8"],
      nowIso: "2026-12-18T12:00:00.000Z",
    });

    const bundleB = service.buildAirGapBundle({
      tenantId: "tenant-med-9",
      namespace: "sovereign-hospital",
      environmentProfile: "hospital",
      endpoints: VALID_AIRGAP_ENDPOINTS,
      licenseKey: license.licenseKey,
      allowedCidrs: ["10.0.0.0/8", "192.168.0.0/16"],
      nowIso: "2026-12-18T12:00:00.000Z",
    });

    expect(bundleA.bundleChecksum).toBe(bundleB.bundleChecksum);
    expect(bundleA.helmValuesYaml).toBe(bundleB.helmValuesYaml);
    expect(bundleA.helmValues.spicedb.offlineMode).toBe(true);
    expect(bundleA.helmValues.r38Hook.failClosed).toBe(true);
    expect(bundleA.helmValues.r08E2ee.externalKmsDisabled).toBe(true);
    expect(bundleA.estimatedDeployMinutes).toBeLessThan(30);
    expect(bundleA.meetsThirtyMinuteTarget).toBe(true);
  });

  test("enforces strict tenant isolation for bundles and egress audit inspection", () => {
    const service = createSovereignAirGapBundleService("test-secret-04");
    const licA = service.issueOfflineLicense({
      tenantId: "tenant-a",
      tier: "sovereign-standard",
      maxSeats: 50,
      maxPods: 10,
      environmentProfile: "government",
      validDays: 60,
      nowIso: "2026-12-01T00:00:00.000Z",
    });
    const licB = service.issueOfflineLicense({
      tenantId: "tenant-b",
      tier: "sovereign-defense",
      maxSeats: 120,
      maxPods: 24,
      environmentProfile: "defense",
      validDays: 60,
      nowIso: "2026-12-01T00:00:00.000Z",
    });

    service.buildAirGapBundle({
      tenantId: "tenant-a",
      namespace: "gov-a",
      environmentProfile: "government",
      endpoints: VALID_AIRGAP_ENDPOINTS,
      licenseKey: licA.licenseKey,
      nowIso: "2026-12-18T12:00:00.000Z",
    });

    expect(() =>
      service.buildAirGapBundle({
        tenantId: "tenant-b",
        namespace: "def-b",
        environmentProfile: "defense",
        endpoints: {
          ...VALID_AIRGAP_ENDPOINTS,
          llmEndpoint: "https://api.anthropic.com/v1",
        },
        licenseKey: licB.licenseKey,
        nowIso: "2026-12-18T12:00:00.000Z",
      })
    ).toThrow("Zero-egress validation failed");

    const stateA = service.inspectTenantAirGapState("tenant-a");
    const stateB = service.inspectTenantAirGapState("tenant-b");

    expect(stateA.bundleCount).toBe(1);
    expect(stateA.latestEgressAudit?.passed).toBe(true);
    expect(stateB.bundleCount).toBe(0);
    expect(stateB.latestEgressAudit?.passed).toBe(false);
  });
});
