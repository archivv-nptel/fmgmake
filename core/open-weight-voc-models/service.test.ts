import { describe, expect, test } from "vitest";
import {
  APPROVED_MODELS,
  ComplianceLicenseError,
  OpenWeightVocModelRouterService,
  QUARANTINED_MODELS,
  TenantIsolationError,
  createDeterministicId,
} from "./index";

describe("OpenWeightVocModelRouterService", () => {
  test("approves all 8 commercial-safe Apache-2.0 and MIT models", () => {
    const service = new OpenWeightVocModelRouterService();
    const expectedApproved = [
      "Qwen3-Embedding-0.6B",
      "Nomic-Embed-v2-MoE",
      "Qwen3.5-4B",
      "Qwen3.5-9B",
      "Qwen3-30B-A3B",
      "Chronos-2",
      "LightGBM",
      "Qwen3Guard-Stream",
    ] as const;

    expect(APPROVED_MODELS.length).toBe(8);
    for (const modelName of expectedApproved) {
      const result = service.validateModelLicense({ modelName });
      expect(result.allowed).toBe(true);
      expect(result.status).toBe("approved");
      expect(result.complianceCode).toBe("COMMERCIAL_SAFE");
    }
  });

  test("blocks all quarantined non-commercial license traps and custom CC BY-NC licenses", () => {
    const service = new OpenWeightVocModelRouterService();
    const quarantinedNames = [
      "Jina Embeddings v3 NC",
      "Jina Reranker v3.5",
      "TimesFM 3.0",
      "TabPFN-2.5",
      "TabPFN-3.5",
    ] as const;

    expect(QUARANTINED_MODELS.length).toBe(5);
    for (const modelName of quarantinedNames) {
      const result = service.validateModelLicense({ modelName });
      expect(result.allowed).toBe(false);
      expect(result.status).toBe("quarantined");
      expect(result.complianceCode).toBe("NON_COMMERCIAL_QUARANTINED");
      expect(result.recommendedAlternative).toBeDefined();
    }

    const customNc = service.validateModelLicense({
      modelName: "Custom-Research-Embed-1B",
      licenseOverride: "CC BY-NC-SA 4.0",
    });
    expect(customNc.allowed).toBe(false);
    expect(customNc.complianceCode).toBe("NON_COMMERCIAL_QUARANTINED");

    expect(() =>
      service.runVocPipeline({
        tenantId: "tenant-alpha",
        tier: "balanced",
        requestedModels: ["Qwen3.5-9B", "TimesFM 3.0"],
        responses: [{ customerId: "cust-1", text: "Great onboarding flow" }],
      })
    ).toThrow(ComplianceLicenseError);
  });

  test("calculates unit economics for budget, balanced, and enterprise combos within target band and >=97% gross margin", () => {
    const service = new OpenWeightVocModelRouterService();
    const tiers = ["budget", "balanced", "enterprise"] as const;

    for (const tier of tiers) {
      const econ = service.calculateComboEconomics({
        tier,
        responseCount: 100_000,
      });
      expect(econ.costPer100kResponsesUsd).toBeGreaterThanOrEqual(0.25);
      expect(econ.costPer100kResponsesUsd).toBeLessThanOrEqual(0.6);
      expect(econ.meetsCostTargetBand).toBe(true);
      expect(econ.grossMarginPercent).toBeGreaterThanOrEqual(97);
      expect(econ.meetsGrossMarginTarget).toBe(true);
      expect(econ.totalInfraCostUsd).toBe(econ.costPer100kResponsesUsd);
    }

    const budget = service.calculateComboEconomics({ tier: "budget", responseCount: 50_000 });
    const enterprise = service.calculateComboEconomics({
      tier: "enterprise",
      responseCount: 50_000,
    });
    expect(budget.gpuHardware).toBe("A40/L4");
    expect(enterprise.gpuHardware).toBe("H100 PCIe");
    expect(budget.totalInfraCostUsd).toBeLessThan(enterprise.totalInfraCostUsd);
  });

  test("runs deterministic Jaccard VoC clustering, adaptive probes, and R26 churn-risk routing with FNV-1a IDs", () => {
    const service = new OpenWeightVocModelRouterService();
    const responses = [
      {
        responseId: "r-1",
        customerId: "cust-101",
        text: "Billing invoice portal broken and slow, considering cancel and switching competitor",
        rating: 1,
      },
      {
        responseId: "r-2",
        customerId: "cust-102",
        text: "Billing invoice portal broken again after outage",
        rating: 2,
      },
      {
        responseId: "r-3",
        customerId: "cust-103",
        text: "Mobile analytics dashboard export works cleanly every morning",
        rating: 5,
      },
    ] as const;

    const firstRun = service.runVocPipeline({
      tenantId: "tenant-acme",
      tier: "balanced",
      responses,
      jaccardThreshold: 0.25,
    });
    const secondRun = service.runVocPipeline({
      tenantId: "tenant-acme",
      tier: "balanced",
      responses,
      jaccardThreshold: 0.25,
    });

    expect(firstRun.runId).toBe(secondRun.runId);
    expect(firstRun.runId).toMatch(/^voc_[0-9a-f]{16}$/);
    expect(createDeterministicId("voc", "sample")).toMatch(/^voc_[0-9a-f]{16}$/);

    expect(firstRun.clusters.length).toBe(2);
    expect(firstRun.clusters[0]?.responseCount).toBe(2);
    expect(firstRun.probes.length).toBe(2);
    expect(firstRun.probes[0]?.generatedByModel).toBe("Qwen3.5-9B");
    expect(firstRun.probes[0]?.guardrailModel).toBe("Qwen3Guard-Stream");

    const topRisk = firstRun.churnSignals[0];
    expect(topRisk?.customerId).toBe("cust-101");
    expect(topRisk?.riskTier).toBe("critical");
    expect(topRisk?.r26CrmRoute).toBe("retention-desk-urgent");
    expect(firstRun.highRiskCount).toBe(2);
  });

  test("enforces strict tenant isolation across pipeline runs", () => {
    const service = new OpenWeightVocModelRouterService();

    service.runVocPipeline({
      tenantId: "tenant-one",
      tier: "budget",
      responses: [{ customerId: "c-1", text: "Checkout latency needs attention", rating: 3 }],
    });
    service.runVocPipeline({
      tenantId: "tenant-two",
      tier: "enterprise",
      responses: [{ customerId: "c-2", text: "Enterprise SSO works smoothly", rating: 5 }],
    });

    const tenantOneRuns = service.listTenantPipelineRuns("tenant-one");
    const tenantTwoRuns = service.listTenantPipelineRuns("tenant-two");
    const tenantThreeRuns = service.listTenantPipelineRuns("tenant-three");

    expect(tenantOneRuns.length).toBe(1);
    expect(tenantOneRuns[0]?.tenantId).toBe("tenant-one");
    expect(tenantTwoRuns.length).toBe(1);
    expect(tenantTwoRuns[0]?.tenantId).toBe("tenant-two");
    expect(tenantThreeRuns.length).toBe(0);

    expect(() => service.listTenantPipelineRuns("   ")).toThrow(TenantIsolationError);
  });
});
