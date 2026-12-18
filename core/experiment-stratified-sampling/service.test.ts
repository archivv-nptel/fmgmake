import { describe, expect, test } from "vitest";
import {
  CrossTenantAccessError,
  ExperimentStratifiedSamplingService,
  InMemoryR16AssignmentProvider,
  fnv1aHash32,
  fnv1aHashHex,
} from "./index";

describe("ExperimentStratifiedSamplingService (R22-F63)", () => {
  test("reads R16 variant assignment and enforces equal-N per-arm quotas with <2% skew", () => {
    const provider = new InMemoryR16AssignmentProvider(true);
    const service = new ExperimentStratifiedSamplingService(provider);

    service.createExperiment({
      tenantId: "tenant-alpha",
      experimentId: "exp-checkout-v2",
      name: "Checkout Flow Qualitative Survey",
      arms: ["control", "treatment"],
      perArmQuota: 60,
      maxSkewPct: 2,
    });

    const subjects = Array.from({ length: 140 }, (_, index) => {
      const arm = index % 2 === 0 ? "control" : "treatment";
      const subjectId = `subj-${index}`;
      const variantHash = fnv1aHashHex(`r16:${subjectId}:${arm}`);
      provider.registerAssignment("tenant-alpha", {
        experimentId: "exp-checkout-v2",
        subjectId,
        arm,
        variantHash,
        exposureEventId: `r07-exp-${index}`,
      });
      return subjectId;
    });

    const results = subjects.map((subjectId) =>
      service.evaluateSample({
        tenantId: "tenant-alpha",
        experimentId: "exp-checkout-v2",
        subjectId,
      })
    );

    const sampled = results.filter((item) => item.sampled);
    const rejectedByQuota = results.filter((item) => item.reason === "arm_quota_reached");

    expect(sampled).toHaveLength(120);
    expect(rejectedByQuota).toHaveLength(20);
    expect(sampled.every((item) => item.assignmentSource === "r16_service")).toBe(true);
    expect(sampled.every((item) => item.fallbackMode === "none")).toBe(true);

    const telemetry = service.getTelemetry("tenant-alpha", "exp-checkout-v2");
    expect(telemetry.totalSampled).toBe(120);
    expect(telemetry.skewPct).toBe(0);
    expect(telemetry.withinSkewBudget).toBe(true);
    expect(telemetry.correlatedExposureCount).toBe(140);
    for (const arm of telemetry.arms) {
      expect(arm.sampledCount).toBe(60);
      expect(arm.fillRatePct).toBe(100);
      expect(arm.quotaReached).toBe(true);
    }
  });

  test("holds overweight arm samples to prevent arm sample skew exceeding 2%", () => {
    const service = new ExperimentStratifiedSamplingService();

    service.createExperiment({
      tenantId: "tenant-alpha",
      experimentId: "exp-skew-guard",
      name: "Skew Guard Verification",
      perArmQuota: 50,
      maxSkewPct: 2,
    });

    const controlBurst = Array.from({ length: 5 }, (_, index) =>
      service.evaluateSample({
        tenantId: "tenant-alpha",
        experimentId: "exp-skew-guard",
        subjectId: `ctrl-${index}`,
        r16Arm: "control",
        r16VariantHash: fnv1aHashHex(`ctrl-${index}`),
      })
    );

    expect(controlBurst[0]?.sampled).toBe(true);
    expect(controlBurst[1]?.sampled).toBe(false);
    expect(controlBurst[1]?.reason).toBe("skew_guard_held");

    const treatmentCatchUp = service.evaluateSample({
      tenantId: "tenant-alpha",
      experimentId: "exp-skew-guard",
      subjectId: "treat-0",
      r16Arm: "treatment",
      r16VariantHash: fnv1aHashHex("treat-0"),
    });

    expect(treatmentCatchUp.sampled).toBe(true);
    expect(treatmentCatchUp.skewPct).toBe(0);
    expect(treatmentCatchUp.withinSkewBudget).toBe(true);
  });

  test("falls back deterministically via FNV-1a when R16 assignment service is offline", () => {
    const provider = new InMemoryR16AssignmentProvider(false);
    const serviceA = new ExperimentStratifiedSamplingService(provider);
    const serviceB = new ExperimentStratifiedSamplingService(provider);

    const config = {
      tenantId: "tenant-beta",
      experimentId: "exp-offline-fallback",
      name: "Offline Fallback Test",
      arms: ["control", "treatment"],
      perArmQuota: 100,
    };
    serviceA.createExperiment(config);
    serviceB.createExperiment(config);

    const subjectIds = Array.from({ length: 20 }, (_, i) => `user-${i}`);
    const resultsA = subjectIds.map((subjectId) =>
      serviceA.evaluateSample({
        tenantId: "tenant-beta",
        experimentId: "exp-offline-fallback",
        subjectId,
      })
    );
    const resultsB = subjectIds.map((subjectId) =>
      serviceB.evaluateSample({
        tenantId: "tenant-beta",
        experimentId: "exp-offline-fallback",
        subjectId,
      })
    );

    for (let i = 0; i < subjectIds.length; i += 1) {
      const resA = resultsA[i];
      const resB = resultsB[i];
      const subjectId = subjectIds[i];
      expect(resA).toBeDefined();
      expect(resB).toBeDefined();
      expect(subjectId).toBeDefined();
      if (resA !== undefined && resB !== undefined && subjectId !== undefined) {
        const expectedHash = fnv1aHashHex(`exp-offline-fallback:${subjectId}`);
        const expectedArm =
          fnv1aHash32(`exp-offline-fallback:${subjectId}`) % 2 === 0 ? "control" : "treatment";
        expect(resA.fallbackMode).toBe("uniform_random");
        expect(resA.assignmentSource).toBe("uniform_random_fallback");
        expect(resA.variantHash).toBe(expectedHash);
        expect(resA.arm).toBe(expectedArm);
        expect(resA.arm).toBe(resB.arm);
        expect(resA.variantHash).toBe(resB.variantHash);
      }
    }

    const telemetry = serviceA.getTelemetry("tenant-beta", "exp-offline-fallback");
    expect(telemetry.fallbackEvaluations).toBe(20);
  });

  test("tracks R07 exposure event correlations and idempotent re-evaluation", () => {
    const service = new ExperimentStratifiedSamplingService();
    service.createExperiment({
      tenantId: "tenant-gamma",
      experimentId: "exp-r07-corr",
      name: "R07 Exposure Correlation",
      perArmQuota: 10,
    });

    const first = service.evaluateSample({
      tenantId: "tenant-gamma",
      experimentId: "exp-r07-corr",
      subjectId: "subj-42",
      r16Arm: "treatment",
      r16VariantHash: "ab12cd34",
      r07ExposureEventId: "r07-evt-1001",
    });

    const repeat = service.evaluateSample({
      tenantId: "tenant-gamma",
      experimentId: "exp-r07-corr",
      subjectId: "subj-42",
      r16Arm: "treatment",
      r16VariantHash: "ab12cd34",
    });

    const followUpCorr = service.correlateExposureEvent({
      tenantId: "tenant-gamma",
      experimentId: "exp-r07-corr",
      subjectId: "subj-42",
      r07ExposureEventId: "r07-evt-1002",
    });

    expect(first.sampled).toBe(true);
    expect(repeat.reason).toBe("already_sampled");
    expect(repeat.armQuotaStatus.sampledCount).toBe(1);
    expect(followUpCorr.arm).toBe("treatment");
    expect(followUpCorr.r16VariantHash).toBe("ab12cd34");
    expect(followUpCorr.sampled).toBe(true);

    const telemetry = service.getTelemetry("tenant-gamma", "exp-r07-corr");
    expect(telemetry.correlatedExposureCount).toBe(2);
    expect(telemetry.correlations.map((c) => c.r07ExposureEventId)).toEqual(["r07-evt-1001", "r07-evt-1002"]);
  });

  test("enforces strict multi-tenant isolation across reads, writes, and listing", () => {
    const service = new ExperimentStratifiedSamplingService();

    service.createExperiment({
      tenantId: "tenant-one",
      experimentId: "exp-b",
      name: "Experiment B",
      perArmQuota: 15,
    });
    service.createExperiment({
      tenantId: "tenant-one",
      experimentId: "exp-a",
      name: "Experiment A",
      perArmQuota: 15,
    });
    service.createExperiment({
      tenantId: "tenant-two",
      experimentId: "exp-c",
      name: "Experiment C",
      perArmQuota: 15,
    });

    expect(() => service.getTelemetry("tenant-two", "exp-a")).toThrowError(CrossTenantAccessError);

    expect(() =>
      service.evaluateSample({
        tenantId: "tenant-two",
        experimentId: "exp-a",
        subjectId: "subj-1",
      })
    ).toThrowError(CrossTenantAccessError);

    expect(() =>
      service.correlateExposureEvent({
        tenantId: "tenant-two",
        experimentId: "exp-a",
        subjectId: "subj-1",
        r07ExposureEventId: "r07-999",
      })
    ).toThrowError(CrossTenantAccessError);

    const tenantOneList = service.listExperiments("tenant-one");
    expect(tenantOneList.map((item) => item.experimentId)).toEqual(["exp-a", "exp-b"]);
  });
});
