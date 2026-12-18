import { describe, expect, test } from "vitest";
import {
  type CohortObservation,
  NpsRegressionError,
  type NpsRegressionInput,
  NpsRegressionService,
  type RebacActorContext,
  SMALL_SAMPLE_THRESHOLD,
  TARGET_R2_THRESHOLD,
  createDeterministicFnvId,
} from "./index";

const ANALYST_A: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "actor-analyst-1",
  roles: ["analyst"],
};

const VIEWER_A: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "actor-viewer-1",
  roles: ["viewer"],
};

const ANALYST_B: RebacActorContext = {
  tenantId: "tenant-beta",
  actorId: "actor-analyst-2",
  roles: ["analyst"],
};

function buildLinearObservations(): CohortObservation[] {
  const rows: CohortObservation[] = [];
  for (let i = 1; i <= 12; i += 1) {
    const onboarding = 2 + (i % 5) * 1.5;
    const support = 1 + ((i * 2) % 6) * 1.2;
    const reliability = 3 + ((i * 3) % 4) * 1.4;
    const npsScore = 10 + 4.5 * onboarding + 2.5 * support + 1.5 * reliability;
    const revenueUsd = 5000 + npsScore * 250;
    rows.push({
      observationId: `obs-${i}`,
      segmentLabel: `Cohort-${i}`,
      npsScore,
      revenueUsd,
      driverScores: {
        onboarding,
        support,
        reliability,
      },
    });
  }
  return rows;
}

function buildDefaultInput(overrides: Partial<NpsRegressionInput> = {}): NpsRegressionInput {
  return {
    cohortId: "cohort-enterprise-q4",
    cohortName: "Enterprise Q4",
    periodLabel: "2026-Q4",
    driverKeys: ["onboarding", "support", "reliability"],
    observations: buildLinearObservations(),
    sampleSize: 48,
    ridgeLambda: 0.05,
    recordedAtIso: "2026-12-18T10:00:00.000Z",
    ...overrides,
  };
}

describe("NpsRegressionService (R22-F41)", () => {
  test("computes ridge coefficients, R² >= 0.75, and Shapley shares summing to 100%", () => {
    const service = new NpsRegressionService();
    const result = service.runRegression(ANALYST_A, buildDefaultInput());

    expect(result.rSquared).toBeGreaterThanOrEqual(TARGET_R2_THRESHOLD);
    expect(result.meetsTargetR2).toBe(true);
    expect(result.drivers).toHaveLength(3);

    const shareSum = result.drivers.reduce((acc, d) => acc + d.shapleySharePct, 0);
    expect(Math.round(shareSum * 100) / 100).toBe(100);
    expect(result.drivers[0]?.driverKey).toBe("onboarding");
    expect(result.drivers[0]?.rank).toBe(1);
    expect(result.drivers[0]?.ridgeCoefficient).toBeGreaterThan(3);
  });

  test("quantifies NPS-to-revenue impact per driver and total attributed revenue", () => {
    const service = new NpsRegressionService();
    const result = service.runRegression(ANALYST_A, buildDefaultInput());

    expect(result.revenuePerNpsPointUsd).toBeCloseTo(250, 1);
    expect(result.totalAttributedRevenueUsd).toBeGreaterThan(0);

    for (const driver of result.drivers) {
      expect(driver.revenueImpactPerUnitUsd).toBeGreaterThan(0);
      expect(driver.attributedRevenueUsd).toBeGreaterThan(0);
    }
  });

  test("emits automatic small-N confidence band warning when sampleSize < 30", () => {
    const service = new NpsRegressionService();
    const smallResult = service.runRegression(ANALYST_A, buildDefaultInput({ sampleSize: 18 }));

    expect(smallResult.confidenceBand.isSmallSample).toBe(true);
    expect(smallResult.confidenceBand.smallSampleThreshold).toBe(SMALL_SAMPLE_THRESHOLD);
    expect(smallResult.confidenceBand.bandWidthLabel).toBe("wide");
    expect(smallResult.confidenceBand.warning).toContain("Small-N confidence band warning");
    expect(smallResult.narrativePayload.caveats.length).toBeGreaterThan(0);

    const largeResult = service.runRegression(ANALYST_A, buildDefaultInput({ sampleSize: 60 }));
    expect(largeResult.confidenceBand.isSmallSample).toBe(false);
    expect(largeResult.confidenceBand.bandWidthLabel).toBe("standard");
    expect(largeResult.confidenceBand.warning).toBeNull();
  });

  test("flags meetsTargetR2 as false when R² is below 0.75", () => {
    const service = new NpsRegressionService();
    const noisyObservations: CohortObservation[] = [
      { observationId: "n1", npsScore: 10, revenueUsd: 1000, driverScores: { speed: 1, quality: 5 } },
      { observationId: "n2", npsScore: 85, revenueUsd: 2500, driverScores: { speed: 1, quality: 5 } },
      { observationId: "n3", npsScore: 15, revenueUsd: 1200, driverScores: { speed: 2, quality: 4 } },
      { observationId: "n4", npsScore: 90, revenueUsd: 3000, driverScores: { speed: 2, quality: 4 } },
    ];

    const result = service.runRegression(
      ANALYST_A,
      buildDefaultInput({
        driverKeys: ["speed", "quality"],
        observations: noisyObservations,
        sampleSize: 40,
      })
    );

    expect(result.rSquared).toBeLessThan(TARGET_R2_THRESHOLD);
    expect(result.meetsTargetR2).toBe(false);
    expect(result.narrativePayload.caveats.some((c) => c.includes("below"))).toBe(true);
  });

  test("builds structured R38 narrative payload and R37/R07 telemetry metadata", () => {
    const service = new NpsRegressionService();
    const result = service.runRegression(ANALYST_A, buildDefaultInput());

    expect(result.narrativePayload.schemaVersion).toBe("r38.v1");
    expect(result.narrativePayload.prompt).toContain("R22-F41");
    expect(result.narrativePayload.executiveSummary).toContain("Enterprise Q4");
    expect(result.narrativePayload.highlights.length).toBeGreaterThanOrEqual(3);

    expect(result.telemetry.featureCode).toBe("R22-F41");
    expect(result.telemetry.r37EventName).toBe("r37.nps_regression.completed");
    expect(result.telemetry.r07MetricNamespace).toBe("r07.econometrics.nps_revenue_attribution");
    expect(result.telemetry.tenantId).toBe(ANALYST_A.tenantId);
    expect(result.telemetry.actorId).toBe(ANALYST_A.actorId);
    expect(result.telemetry.metrics.meetsTargetR2).toBe(true);
  });

  test("enforces tenant isolation and ReBAC roles across read, write, and delete", () => {
    const service = new NpsRegressionService();
    const created = service.runRegression(ANALYST_A, buildDefaultInput());

    expect(service.getRun(VIEWER_A, created.runId)?.runId).toBe(created.runId);
    expect(service.getRun(ANALYST_B, created.runId)).toBeNull();
    expect(service.listRuns(ANALYST_B)).toHaveLength(0);
    expect(service.deleteRun(ANALYST_B, created.runId)).toBe(false);

    expect(() => service.runRegression(VIEWER_A, buildDefaultInput())).toThrow(NpsRegressionError);
    expect(() => service.deleteRun(VIEWER_A, created.runId)).toThrow(NpsRegressionError);

    expect(service.deleteRun(ANALYST_A, created.runId)).toBe(true);
    expect(service.getRun(ANALYST_A, created.runId)).toBeNull();
  });

  test("generates deterministic pure-TS FNV-1a run IDs for identical inputs", () => {
    const service = new NpsRegressionService();
    const first = service.runRegression(ANALYST_A, buildDefaultInput());
    const second = service.runRegression(ANALYST_A, buildDefaultInput());

    expect(first.runId).toBe(second.runId);
    expect(first.runId).toMatch(/^npsreg_[0-9a-f]{16}$/);
    expect(createDeterministicFnvId("npsreg", "same-seed")).toBe(
      createDeterministicFnvId("npsreg", "same-seed")
    );
  });
});
