import { describe, expect, test } from "vitest";
import {
  MAX_TASKS_PER_RESPONDENT,
  MaxDiffConjointError,
  createMaxDiffConjointService,
  generateBibdDesign,
  generateDeterministicId,
} from "./index";
import type { ActorContext, ResearchItem, TaskChoice } from "./index";

const FIXED_NOW = "2026-12-18T10:00:00.000Z";

const OWNER_A: ActorContext = {
  tenantId: "tenant-alpha",
  userId: "user-a1",
  roles: ["owner"],
};

const ANALYST_A: ActorContext = {
  tenantId: "tenant-alpha",
  userId: "user-a2",
  roles: ["analyst"],
};

const VIEWER_A: ActorContext = {
  tenantId: "tenant-alpha",
  userId: "user-a3",
  roles: ["viewer"],
};

const OWNER_B: ActorContext = {
  tenantId: "tenant-beta",
  userId: "user-b1",
  roles: ["owner"],
};

const SAMPLE_ITEMS: readonly ResearchItem[] = [
  { id: "sso", label: "Enterprise SSO", attribute: "security", priceDelta: 30 },
  { id: "audit", label: "Audit Logs", attribute: "security", priceDelta: 20 },
  {
    id: "ai_copilot",
    label: "AI Copilot",
    attribute: "automation",
    priceDelta: 45,
  },
  {
    id: "sla_999",
    label: "99.9% SLA",
    attribute: "reliability",
    priceDelta: 25,
  },
  {
    id: "api_unlimited",
    label: "Unlimited API",
    attribute: "platform",
    priceDelta: 15,
  },
  {
    id: "custom_theme",
    label: "Custom Branding",
    attribute: "ui",
    priceDelta: 5,
  },
];

function buildDeterministicChoices(
  tasks: readonly {
    readonly taskIndex: number;
    readonly itemIds: readonly string[];
  }[],
  preferredOrder: readonly string[],
  selectedPrice: number
): readonly TaskChoice[] {
  return tasks.map((task) => {
    const ranked = task.itemIds.toSorted((a, b) => preferredOrder.indexOf(a) - preferredOrder.indexOf(b));
    const bestItemId = ranked[0] ?? task.itemIds[0] ?? "";
    const worstItemId = ranked.at(-1) ?? task.itemIds[1] ?? "";
    return {
      taskIndex: task.taskIndex,
      bestItemId,
      worstItemId,
      selectedPrice,
    };
  });
}

describe("MaxDiffConjointService (R22-F50)", () => {
  test("enforces the hard 8-task respondent fatigue cap and balances BIBD appearances", () => {
    const design = generateBibdDesign(SAMPLE_ITEMS, 14, 4);

    expect(design.tasksPerRespondent).toBe(MAX_TASKS_PER_RESPONDENT);
    expect(design.tasks).toHaveLength(8);
    expect(design.fatigueCapApplied).toBe(true);
    expect(design.requestedTasks).toBe(14);
    expect(design.balanceRatio).toBeGreaterThanOrEqual(0.8);

    for (const task of design.tasks) {
      expect(task.itemIds).toHaveLength(4);
      expect(new Set(task.itemIds).size).toBe(4);
    }
  });

  test("generates deterministic pure-TS FNV-1a IDs without randomness", () => {
    const first = generateDeterministicId("mdc", ["tenant-alpha", "Pricing Q4"]);
    const second = generateDeterministicId("mdc", ["tenant-alpha", "Pricing Q4"]);
    const different = generateDeterministicId("mdc", ["tenant-beta", "Pricing Q4"]);

    expect(first).toBe(second);
    expect(first).not.toBe(different);
    expect(first).toMatch(/^mdc_[0-9a-f]{16}$/);
  });

  test("computes Best-Worst scores, zero-centered HB utilities, and preference shares summing to 100%", () => {
    const service = createMaxDiffConjointService({ now: () => FIXED_NOW });
    const study = service.createStudy(OWNER_A, {
      name: "SaaS Packaging Study",
      mode: "hybrid",
      items: SAMPLE_ITEMS,
      itemsPerTask: 4,
      requestedTasksPerRespondent: 8,
      basePrice: 120,
    });

    const order1 = ["ai_copilot", "sso", "sla_999", "audit", "api_unlimited", "custom_theme"];
    const order2 = ["ai_copilot", "sla_999", "sso", "api_unlimited", "audit", "custom_theme"];

    service.submitResponse(ANALYST_A, {
      studyId: study.id,
      respondentKey: "resp-1",
      choices: buildDeterministicChoices(study.design.tasks, order1, 135),
    });
    service.submitResponse(ANALYST_A, {
      studyId: study.id,
      respondentKey: "resp-2",
      choices: buildDeterministicChoices(study.design.tasks, order2, 115),
    });

    const analysis = service.analyzeStudy(VIEWER_A, study.id);
    expect(analysis.respondentCount).toBe(2);
    expect(analysis.totalChoices).toBe(16);
    expect(analysis.convergenceIterations).toBe(12);

    const utilityMean =
      analysis.items.reduce((acc, item) => acc + item.zeroCenteredUtility, 0) / analysis.items.length;
    expect(Math.abs(utilityMean)).toBeLessThan(0.01);

    const shareSum = analysis.items.reduce((acc, item) => acc + item.preferenceSharePct, 0);
    expect(Math.round(shareSum * 100) / 100).toBe(100);

    const copilot = analysis.items.find((i) => i.itemId === "ai_copilot");
    const theme = analysis.items.find((i) => i.itemId === "custom_theme");
    expect(copilot).toBeDefined();
    expect(theme).toBeDefined();
    expect(copilot?.bestWorstScore ?? 0).toBeGreaterThan(theme?.bestWorstScore ?? 0);
    expect(copilot?.preferenceSharePct ?? 0).toBeGreaterThan(theme?.preferenceSharePct ?? 0);
  });

  test("computes conjoint price-elasticity curve and willingness-to-pay trade-offs", () => {
    const service = createMaxDiffConjointService({ now: () => FIXED_NOW });
    const study = service.createStudy(OWNER_A, {
      name: "Conjoint Price Ladder",
      mode: "conjoint",
      currency: "USD",
      basePrice: 100,
      items: SAMPLE_ITEMS,
      pricePoints: [
        { price: 79, label: "Starter" },
        { price: 99, label: "Growth" },
        { price: 129, label: "Scale" },
        { price: 169, label: "Enterprise" },
      ],
    });

    const order = ["ai_copilot", "sso", "audit", "sla_999", "api_unlimited", "custom_theme"];
    service.submitResponse(OWNER_A, {
      studyId: study.id,
      respondentKey: "resp-price-1",
      choices: buildDeterministicChoices(study.design.tasks, order, 129),
    });

    const analysis = service.analyzeStudy(OWNER_A, study.id);
    const { pricingTradeoff } = analysis;

    expect(pricingTradeoff.priceUtilitySlope).toBeLessThan(0);
    expect(pricingTradeoff.averageElasticity).toBeLessThan(0);
    expect(pricingTradeoff.elasticityCurve).toHaveLength(4);
    expect(pricingTradeoff.wtpByItem).toHaveLength(SAMPLE_ITEMS.length);

    const firstPoint = pricingTradeoff.elasticityCurve[0];
    const lastPoint = pricingTradeoff.elasticityCurve[3];
    expect(firstPoint?.predictedSharePct ?? 0).toBeGreaterThan(lastPoint?.predictedSharePct ?? 0);

    const copilotWtp = pricingTradeoff.wtpByItem.find((w) => w.itemId === "ai_copilot");
    const themeWtp = pricingTradeoff.wtpByItem.find((w) => w.itemId === "custom_theme");
    expect(copilotWtp?.wtpDelta ?? 0).toBeGreaterThan(themeWtp?.wtpDelta ?? 0);
  });

  test("produces a valid R37 analytics export payload with fatigue compliance metadata", () => {
    const service = createMaxDiffConjointService({ now: () => FIXED_NOW });
    const study = service.createStudy(OWNER_A, {
      name: "R37 Export Verification",
      mode: "maxdiff",
      items: SAMPLE_ITEMS,
      requestedTasksPerRespondent: 12,
    });

    const order = ["sso", "ai_copilot", "sla_999", "audit", "api_unlimited", "custom_theme"];
    service.submitResponse(OWNER_A, {
      studyId: study.id,
      respondentKey: "resp-r37",
      choices: buildDeterministicChoices(study.design.tasks, order, 100),
    });

    const payload = service.exportR37Analytics(VIEWER_A, study.id);
    expect(payload.schemaVersion).toBe("r37.v1");
    expect(payload.featureCode).toBe("R22-F50");
    expect(payload.exportId).toMatch(/^r37_[0-9a-f]{16}$/);
    expect(payload.fatigueCompliance.maxTasksCap).toBe(8);
    expect(payload.fatigueCompliance.actualTasksPerRespondent).toBe(8);
    expect(payload.fatigueCompliance.fatigueCapApplied).toBe(true);
    expect(payload.summary.preferenceShareSumPct).toBe(100);
    expect(payload.summary.topItemId).toBe("sso");
    expect(payload.exportedAt).toBe(FIXED_NOW);
  });

  test("enforces strict tenant isolation across read, analyze, export, and delete", () => {
    const service = createMaxDiffConjointService({ now: () => FIXED_NOW });
    const study = service.createStudy(OWNER_A, {
      name: "Tenant Alpha Confidential",
      mode: "hybrid",
      items: SAMPLE_ITEMS,
    });

    expect(service.listStudies(OWNER_A)).toHaveLength(1);
    expect(service.listStudies(OWNER_B)).toHaveLength(0);

    expect(() => service.getStudy(OWNER_B, study.id)).toThrowError(MaxDiffConjointError);
    expect(() => service.analyzeStudy(OWNER_B, study.id)).toThrowError(MaxDiffConjointError);
    expect(() => service.exportR37Analytics(OWNER_B, study.id)).toThrowError(MaxDiffConjointError);
    expect(() => service.deleteStudy(OWNER_B, study.id)).toThrowError(MaxDiffConjointError);
  });

  test("enforces ReBAC role restrictions for viewer and analyst actors", () => {
    const service = createMaxDiffConjointService({ now: () => FIXED_NOW });

    expect(() =>
      service.createStudy(VIEWER_A, {
        name: "Unauthorized Create",
        mode: "maxdiff",
        items: SAMPLE_ITEMS,
      })
    ).toThrowError(MaxDiffConjointError);

    const study = service.createStudy(ANALYST_A, {
      name: "Analyst Created Study",
      mode: "maxdiff",
      items: SAMPLE_ITEMS,
    });

    expect(() => service.deleteStudy(ANALYST_A, study.id)).toThrowError(MaxDiffConjointError);

    const deleted = service.deleteStudy(OWNER_A, study.id);
    expect(deleted).toEqual({ deleted: true, studyId: study.id });
  });

  test("rejects invalid choices where best equals worst or item is absent from task", () => {
    const service = createMaxDiffConjointService({ now: () => FIXED_NOW });
    const study = service.createStudy(OWNER_A, {
      name: "Validation Study",
      mode: "maxdiff",
      items: SAMPLE_ITEMS,
    });

    const firstTask = study.design.tasks[0];
    const firstItem = firstTask?.itemIds[0] ?? "sso";

    expect(() =>
      service.submitResponse(OWNER_A, {
        studyId: study.id,
        respondentKey: "resp-bad-1",
        choices: [
          {
            taskIndex: 0,
            bestItemId: firstItem,
            worstItemId: firstItem,
          },
        ],
      })
    ).toThrowError(MaxDiffConjointError);

    expect(() =>
      service.submitResponse(OWNER_A, {
        studyId: study.id,
        respondentKey: "resp-bad-2",
        choices: [
          {
            taskIndex: 0,
            bestItemId: firstItem,
            worstItemId: "nonexistent_item",
          },
        ],
      })
    ).toThrowError(MaxDiffConjointError);
  });
});
