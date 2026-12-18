import { describe, expect, test } from "vitest";
import { createSovereignAirGapBundleService } from "../../../../../../../core/sovereign-airgap-bundle";
import { createSovereignAirGapHandlers } from "./handlers";

const ROUTE_URL = "http://localhost:3000/api/v2/fmgmake/sovereign-self-hosted-air-gap-bundle";

const INTERNAL_ENDPOINTS = {
  llmEndpoint: "https://vllm.local.svc.cluster.local:8443",
  databaseEndpoint: "postgresql://10.10.0.5:5432/sovereign",
  spicedbEndpoint: "grpcs://spicedb.local.svc.cluster.local:50051",
  telemetryEndpoint: null,
  telemetryEnabled: false,
  imageRegistryEndpoint: "registry.airgap.internal:5000/fmgmake",
};

function postJson(payload: unknown): Request {
  return new Request(ROUTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("Sovereign Self-Hosted Air-Gap Bundle API Route (R22-F74)", () => {
  test("POST issue_offline_license issues a signed FNV-1a offline license", async () => {
    const handlers = createSovereignAirGapHandlers(createSovereignAirGapBundleService("route-secret-1"));

    const response = await handlers.POST(
      postJson({
        action: "issue_offline_license",
        tenantId: "tenant-dod-01",
        tier: "sovereign-defense",
        maxSeats: 200,
        maxPods: 32,
        environmentProfile: "defense",
        validDays: 180,
        nowIso: "2026-12-01T00:00:00.000Z",
      })
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      action: string;
      license: { algorithm: string; licenseKey: string };
    };
    expect(body.action).toBe("issue_offline_license");
    expect(body.license.algorithm).toBe("fnv1a-keyed-128");
    expect(body.license.licenseKey.startsWith("SOV1.")).toBe(true);
  });

  test("POST verify_license accepts valid tenant license and rejects cross-tenant use", async () => {
    const handlers = createSovereignAirGapHandlers(createSovereignAirGapBundleService("route-secret-2"));

    const issueRes = await handlers.POST(
      postJson({
        action: "issue_offline_license",
        tenantId: "tenant-hosp-02",
        tier: "sovereign-clinical",
        maxSeats: 150,
        maxPods: 20,
        environmentProfile: "hospital",
        validDays: 90,
        nowIso: "2026-12-01T00:00:00.000Z",
      })
    );
    const issued = (await issueRes.json()) as { license: { licenseKey: string } };

    const validRes = await handlers.POST(
      postJson({
        action: "verify_license",
        tenantId: "tenant-hosp-02",
        licenseKey: issued.license.licenseKey,
        requestedSeats: 100,
        requestedPods: 10,
        nowIso: "2026-12-18T00:00:00.000Z",
      })
    );
    expect(validRes.status).toBe(200);

    const crossTenantRes = await handlers.POST(
      postJson({
        action: "verify_license",
        tenantId: "tenant-other",
        licenseKey: issued.license.licenseKey,
        nowIso: "2026-12-18T00:00:00.000Z",
      })
    );
    expect(crossTenantRes.status).toBe(403);
  });

  test("POST build_airgap_bundle returns deterministic Helm manifest and <30m checklist", async () => {
    const handlers = createSovereignAirGapHandlers(createSovereignAirGapBundleService("route-secret-3"));

    const issueRes = await handlers.POST(
      postJson({
        action: "issue_offline_license",
        tenantId: "tenant-gov-03",
        tier: "sovereign-standard",
        maxSeats: 100,
        maxPods: 16,
        environmentProfile: "government",
        validDays: 120,
        nowIso: "2026-12-01T00:00:00.000Z",
      })
    );
    const issued = (await issueRes.json()) as { license: { licenseKey: string } };

    const buildRes = await handlers.POST(
      postJson({
        action: "build_airgap_bundle",
        tenantId: "tenant-gov-03",
        namespace: "sovereign-gov",
        environmentProfile: "government",
        endpoints: INTERNAL_ENDPOINTS,
        licenseKey: issued.license.licenseKey,
        nowIso: "2026-12-18T12:00:00.000Z",
      })
    );

    expect(buildRes.status).toBe(201);
    const body = (await buildRes.json()) as {
      bundle: {
        bundleChecksum: string;
        meetsThirtyMinuteTarget: boolean;
        helmValuesYaml: string;
      };
    };
    expect(body.bundle.bundleChecksum).toMatch(/^[0-9a-f]{32}$/);
    expect(body.bundle.meetsThirtyMinuteTarget).toBe(true);
    expect(body.bundle.helmValuesYaml).toContain("offlineMode: true");
  });

  test("POST build_airgap_bundle rejects external egress endpoints with 422", async () => {
    const handlers = createSovereignAirGapHandlers(createSovereignAirGapBundleService("route-secret-4"));

    const issueRes = await handlers.POST(
      postJson({
        action: "issue_offline_license",
        tenantId: "tenant-gov-04",
        tier: "sovereign-defense",
        maxSeats: 80,
        maxPods: 12,
        environmentProfile: "defense",
        validDays: 60,
        nowIso: "2026-12-01T00:00:00.000Z",
      })
    );
    const issued = (await issueRes.json()) as { license: { licenseKey: string } };

    const buildRes = await handlers.POST(
      postJson({
        action: "build_airgap_bundle",
        tenantId: "tenant-gov-04",
        namespace: "def-airgap",
        environmentProfile: "defense",
        endpoints: {
          ...INTERNAL_ENDPOINTS,
          telemetryEnabled: true,
          telemetryEndpoint: "https://metrics.external.io/v1",
        },
        licenseKey: issued.license.licenseKey,
        nowIso: "2026-12-18T12:00:00.000Z",
      })
    );

    expect(buildRes.status).toBe(422);
    const body = (await buildRes.json()) as { error: string };
    expect(body.error).toContain("Zero-egress validation failed");
  });

  test("GET inspects tenant-isolated air-gap bundles and requires tenantId", async () => {
    const handlers = createSovereignAirGapHandlers(createSovereignAirGapBundleService("route-secret-5"));

    const missingTenantRes = await handlers.GET(new Request(ROUTE_URL));
    expect(missingTenantRes.status).toBe(400);

    const issueRes = await handlers.POST(
      postJson({
        action: "issue_offline_license",
        tenantId: "tenant-iso-a",
        tier: "sovereign-clinical",
        maxSeats: 60,
        maxPods: 8,
        environmentProfile: "hospital",
        validDays: 30,
        nowIso: "2026-12-01T00:00:00.000Z",
      })
    );
    const issued = (await issueRes.json()) as { license: { licenseKey: string } };

    await handlers.POST(
      postJson({
        action: "build_airgap_bundle",
        tenantId: "tenant-iso-a",
        namespace: "hosp-a",
        environmentProfile: "hospital",
        endpoints: INTERNAL_ENDPOINTS,
        licenseKey: issued.license.licenseKey,
        nowIso: "2026-12-18T12:00:00.000Z",
      })
    );

    const inspectA = await handlers.GET(new Request(`${ROUTE_URL}?tenantId=tenant-iso-a`));
    expect(inspectA.status).toBe(200);
    const bodyA = (await inspectA.json()) as {
      bundleCount: number;
      latestEgressAudit: { passed: boolean } | null;
    };
    expect(bodyA.bundleCount).toBe(1);
    expect(bodyA.latestEgressAudit?.passed).toBe(true);

    const inspectB = await handlers.GET(new Request(`${ROUTE_URL}?tenantId=tenant-iso-b`));
    expect(inspectB.status).toBe(200);
    const bodyB = (await inspectB.json()) as { bundleCount: number };
    expect(bodyB.bundleCount).toBe(0);
  });

  test("POST rejects invalid JSON and unsupported actions with 400", async () => {
    const handlers = createSovereignAirGapHandlers(createSovereignAirGapBundleService("route-secret-6"));

    const badJsonRes = await handlers.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badActionRes = await handlers.POST(
      postJson({
        action: "unknown_action",
        tenantId: "tenant-x",
      })
    );
    expect(badActionRes.status).toBe(400);
  });
});
