import { describe, expect, test } from "vitest";
import {
  EmployeeExSuiteService,
  ExSuiteError,
  R08_E2EE_PROTOCOL,
  R38_THEME_SCHEMA_VERSION,
  STRICT_MIN_ANONYMITY_K,
  createDeterministicId,
} from "./index";
import type { OrgUnit, R08E2eeEnvelopeMetadata, RebacActorContext } from "./index";

const HR_ADMIN_TENANT_A: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "admin-1",
  roles: ["hr_admin"],
};

const HR_ADMIN_TENANT_B: RebacActorContext = {
  tenantId: "tenant-beta",
  actorId: "admin-2",
  roles: ["hr_admin"],
};

const EMPLOYEE_TENANT_A: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "emp-99",
  roles: ["employee"],
};

const ORG_TREE: readonly OrgUnit[] = [
  { id: "org-root", name: "Engineering", parentId: null },
  { id: "org-platform", name: "Platform", parentId: "org-root" },
  { id: "org-ml", name: "Applied ML", parentId: "org-platform" },
  { id: "org-web", name: "Web Experience", parentId: "org-root" },
];

function makeEnvelope(index: number, keyId = "kms-r08-2026"): R08E2eeEnvelopeMetadata {
  return {
    protocol: R08_E2EE_PROTOCOL,
    keyId,
    algorithm: "AES-256-GCM",
    ciphertextDigest: `digest_${index}_abc123`,
    nonce: `nonce_${index}_xyz789`,
    encryptedAt: "2026-06-15T10:00:00.000Z",
  };
}

describe("EmployeeExSuiteService (R22-F49)", () => {
  test("enforces strict k>=5 floor even when a lower threshold is requested and generates deterministic FNV-1a IDs", () => {
    const service = new EmployeeExSuiteService();
    const cycle = service.createCycle(HR_ADMIN_TENANT_A, {
      title: "Q2 Pulse EX",
      mode: "pulse",
      kThreshold: 2,
      orgUnits: ORG_TREE,
      createdAt: "2026-06-01T00:00:00.000Z",
    });

    expect(cycle.kThreshold).toBe(STRICT_MIN_ANONYMITY_K);
    const expectedId = createDeterministicId(
      "excyc",
      "tenant-alpha|pulse|Q2 Pulse EX|2026-06-01T00:00:00.000Z"
    );
    expect(cycle.id).toBe(expectedId);
  });

  test("rolls up small teams (<5 unique respondents) into parent org units until k>=5 is satisfied", () => {
    const service = new EmployeeExSuiteService();
    const cycle = service.createCycle(HR_ADMIN_TENANT_A, {
      title: "H1 360 Review",
      mode: "review_360",
      orgUnits: ORG_TREE,
    });

    for (let i = 1; i <= 3; i += 1) {
      service.submitResponse(EMPLOYEE_TENANT_A, {
        cycleId: cycle.id,
        orgUnitId: "org-ml",
        respondentId: `ml-emp-${i}`,
        scores: { engagement: 4, growth: 3 },
        themes: ["tooling", "career growth"],
        e2eeEnvelope: makeEnvelope(i, "kms-key-a"),
      });
    }
    for (let i = 4; i <= 5; i += 1) {
      service.submitResponse(EMPLOYEE_TENANT_A, {
        cycleId: cycle.id,
        orgUnitId: "org-platform",
        respondentId: `plat-emp-${i}`,
        scores: { engagement: 5, growth: 4 },
        themes: ["tooling"],
        e2eeEnvelope: makeEnvelope(i, "kms-key-b"),
      });
    }

    const report = service.getAggregateReport(HR_ADMIN_TENANT_A, cycle.id);

    expect(report.suppressed).toBe(false);
    expect(report.totalUniqueRespondents).toBe(5);
    expect(report.publishedUnits).toHaveLength(1);

    const platformAgg = report.publishedUnits[0];
    expect(platformAgg?.unitId).toBe("org-platform");
    expect(platformAgg?.uniqueRespondentCount).toBe(5);
    expect(platformAgg?.absorbedUnitIds).toEqual(["org-ml"]);
    expect(platformAgg?.dimensionAverages.engagement).toBe(4.4);

    const mlDisposition = report.unitDispositions.find((d) => d.unitId === "org-ml");
    expect(mlDisposition?.disposition).toBe("rolled_up");
    expect(mlDisposition?.rolledUpIntoUnitId).toBe("org-platform");
  });

  test("suppresses unit-level breakdown and R38 themes when root still has fewer than 5 unique respondents", () => {
    const service = new EmployeeExSuiteService();
    const cycle = service.createCycle(HR_ADMIN_TENANT_A, {
      title: "Small Pilot Pulse",
      mode: "pulse",
      orgUnits: ORG_TREE,
    });

    for (let i = 1; i <= 6; i += 1) {
      service.submitResponse(EMPLOYEE_TENANT_A, {
        cycleId: cycle.id,
        orgUnitId: "org-ml",
        respondentId: `emp-${(i % 4) + 1}`,
        scores: { wellbeing: 2 },
        themes: ["burnout"],
        e2eeEnvelope: makeEnvelope(i),
      });
    }

    const report = service.getAggregateReport(HR_ADMIN_TENANT_A, cycle.id);

    expect(report.suppressed).toBe(true);
    expect(report.suppressionReason).toContain("k=5");
    expect(report.totalUniqueRespondents).toBeNull();
    expect(report.publishedUnits).toHaveLength(0);
    expect(report.r38ThemePayload.suppressed).toBe(true);
    expect(report.r38ThemePayload.themes).toHaveLength(0);
  });

  test("strips respondent identifiers from aggregate views and outputs R08 E2EE summary and R38 themes", () => {
    const service = new EmployeeExSuiteService();
    const cycle = service.createCycle(HR_ADMIN_TENANT_A, {
      title: "Annual EX Benchmark",
      mode: "pulse",
      orgUnits: ORG_TREE,
    });

    for (let i = 1; i <= 5; i += 1) {
      service.submitResponse(EMPLOYEE_TENANT_A, {
        cycleId: cycle.id,
        orgUnitId: "org-web",
        respondentId: `secret-user-email-${i}@corp.internal`,
        scores: { safety: 4.5, clarity: 4.0 },
        themes: i <= 3 ? ["async rituals", "rare-theme"] : ["async rituals"],
        e2eeEnvelope: makeEnvelope(i, "kms-r08-prod"),
      });
    }

    const report = service.getAggregateReport(HR_ADMIN_TENANT_A, cycle.id);
    const serialized = JSON.stringify(report);

    expect(serialized).not.toContain("secret-user-email");
    expect(serialized).not.toContain("respondentHash");
    expect(report.e2eeSummary).toEqual({
      protocol: R08_E2EE_PROTOCOL,
      verifiedEnvelopeCount: 5,
      keyIds: ["kms-r08-prod"],
      allVerified: true,
    });
    expect(report.r38ThemePayload.schemaVersion).toBe(R38_THEME_SCHEMA_VERSION);
    expect(report.r38ThemePayload.themes).toHaveLength(1);
    expect(report.r38ThemePayload.themes[0]?.theme).toBe("async rituals");
    expect(report.r38ThemePayload.themes[0]?.sentimentBand).toBe("positive");
  });

  test("enforces ReBAC tenant isolation and role boundaries across cycles and reports", () => {
    const service = new EmployeeExSuiteService();
    const cycle = service.createCycle(HR_ADMIN_TENANT_A, {
      title: "Tenant A Only",
      mode: "pulse",
      orgUnits: ORG_TREE,
    });

    expect(service.listCycles(HR_ADMIN_TENANT_B)).toHaveLength(0);

    expect(() => service.getAggregateReport(HR_ADMIN_TENANT_B, cycle.id)).toThrowError(ExSuiteError);
    expect(() => service.deleteCycle(HR_ADMIN_TENANT_B, cycle.id)).toThrowError(ExSuiteError);
    expect(() => service.getAggregateReport(EMPLOYEE_TENANT_A, cycle.id)).toThrowError(ExSuiteError);
  });

  test("scopes people_manager aggregate visibility to allowedOrgUnitIds and supports cycle deletion", () => {
    const service = new EmployeeExSuiteService();
    const cycle = service.createCycle(HR_ADMIN_TENANT_A, {
      title: "Manager Scoped Pulse",
      mode: "pulse",
      orgUnits: ORG_TREE,
    });

    for (let i = 1; i <= 5; i += 1) {
      service.submitResponse(EMPLOYEE_TENANT_A, {
        cycleId: cycle.id,
        orgUnitId: "org-web",
        respondentId: `web-${i}`,
        scores: { engagement: 4 },
        themes: ["autonomy"],
        e2eeEnvelope: makeEnvelope(i),
      });
      service.submitResponse(EMPLOYEE_TENANT_A, {
        cycleId: cycle.id,
        orgUnitId: "org-platform",
        respondentId: `plat-${i}`,
        scores: { engagement: 2 },
        themes: ["oncall load"],
        e2eeEnvelope: makeEnvelope(i + 10),
      });
    }

    const webManager: RebacActorContext = {
      tenantId: "tenant-alpha",
      actorId: "mgr-web",
      roles: ["people_manager"],
      allowedOrgUnitIds: ["org-web"],
    };

    const managerReport = service.getAggregateReport(webManager, cycle.id);
    expect(managerReport.publishedUnits).toHaveLength(1);
    expect(managerReport.publishedUnits[0]?.unitId).toBe("org-web");

    const deleted = service.deleteCycle(HR_ADMIN_TENANT_A, cycle.id);
    expect(deleted.deletedCycleId).toBe(cycle.id);
    expect(service.listCycles(HR_ADMIN_TENANT_A)).toHaveLength(0);
  });
});
