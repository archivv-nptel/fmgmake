import { describe, expect, test } from "vitest";
import {
  VanWestendorpCrossTenantError,
  VanWestendorpNotFoundError,
  VanWestendorpValidationError,
  createVanWestendorpService,
  fnv1aHex,
  validateMonotonicResponse,
} from "./index";

describe("VanWestendorpService", () => {
  test("validates monotonic responses and rejects irrational, negative, or non-finite inputs", () => {
    expect(
      validateMonotonicResponse({
        tooCheap: 10,
        cheap: 20,
        expensive: 40,
        tooExpensive: 50,
      })
    ).toEqual({ valid: true, reason: null });

    expect(
      validateMonotonicResponse({
        tooCheap: 25,
        cheap: 20,
        expensive: 40,
        tooExpensive: 50,
      }).valid
    ).toBe(false);

    expect(
      validateMonotonicResponse({
        tooCheap: -5,
        cheap: 20,
        expensive: 40,
        tooExpensive: 50,
      }).valid
    ).toBe(false);

    expect(
      validateMonotonicResponse({
        tooCheap: 10,
        cheap: Number.NaN,
        expensive: 40,
        tooExpensive: 50,
      }).valid
    ).toBe(false);

    expect(
      validateMonotonicResponse({
        tooCheap: 10,
        cheap: 20,
        expensive: 40,
        tooExpensive: Number.POSITIVE_INFINITY,
      }).valid
    ).toBe(false);
  });

  test("tracks rejected irrational responses separately from valid responses", () => {
    const service = createVanWestendorpService();
    const study = service.createStudy("tenant-alpha", {
      name: "Pro Plan Pricing",
      productName: "FMG Pro",
      currency: "USD",
    });

    const accepted = service.submitResponse("tenant-alpha", study.id, {
      respondentId: "r1",
      tooCheap: 15,
      cheap: 25,
      expensive: 45,
      tooExpensive: 60,
    });
    expect(accepted.accepted).toBe(true);
    expect(accepted.validResponseCount).toBe(1);
    expect(accepted.rejectedIrrationalCount).toBe(0);

    const rejected = service.submitResponse("tenant-alpha", study.id, {
      respondentId: "r2",
      tooCheap: 30,
      cheap: 20,
      expensive: 45,
      tooExpensive: 60,
    });
    expect(rejected.accepted).toBe(false);
    expect(rejected.response).toBeNull();
    expect(rejected.validResponseCount).toBe(1);
    expect(rejected.rejectedIrrationalCount).toBe(1);

    const updated = service.getStudy("tenant-alpha", study.id);
    expect(updated.responses).toHaveLength(1);
    expect(updated.rejectedIrrationalCount).toBe(1);
  });

  test("computes cumulative curves, four Van Westendorp intersections, acceptable range, R38 narrative, and R37 export series", () => {
    const service = createVanWestendorpService();
    const study = service.createStudy("tenant-alpha", {
      name: "Q4 SaaS Tier Study",
      productName: "Analytics Cloud",
      currency: "USD",
    });

    const sample = [
      { tooCheap: 10, cheap: 20, expensive: 40, tooExpensive: 50 },
      { tooCheap: 15, cheap: 25, expensive: 45, tooExpensive: 55 },
      { tooCheap: 20, cheap: 30, expensive: 50, tooExpensive: 60 },
    ];

    for (const entry of sample) {
      const result = service.submitResponse("tenant-alpha", study.id, entry);
      expect(result.accepted).toBe(true);
    }

    const analysis = service.analyzeStudy("tenant-alpha", study.id);
    expect(analysis.validResponseCount).toBe(3);
    expect(analysis.rejectedIrrationalCount).toBe(0);

    expect(analysis.intersections.pmc).toBe(22.5);
    expect(analysis.intersections.pme).toBe(47.5);
    expect(analysis.intersections.opp).toBe(35);
    expect(analysis.intersections.idp).toBe(35);

    expect(analysis.acceptablePriceRange).toEqual({ min: 22.5, max: 47.5 });
    expect(analysis.recommendedOptimalPrice).toBe(35);

    expect(analysis.curves.length).toBe(10);
    expect(analysis.curves.at(0)?.price).toBe(10);
    expect(analysis.curves.at(-1)?.price).toBe(60);

    expect(analysis.r38NarrativeSummary.schemaVersion).toBe("r38.v1");
    expect(analysis.r38NarrativeSummary.recommendedOptimalPrice).toBe(35);
    expect(analysis.r38NarrativeSummary.highlights).toHaveLength(4);

    expect(analysis.r37ExportSeries.schemaVersion).toBe("r37.v1");
    expect(analysis.r37ExportSeries.pricePoints).toHaveLength(10);
    expect(analysis.r37ExportSeries.series).toHaveLength(6);
    expect(analysis.r37ExportSeries.markers).toHaveLength(4);
  });

  test("handles overlapping response ranges with strict linear interpolation", () => {
    const service = createVanWestendorpService();
    const study = service.createStudy("tenant-beta", {
      name: "Consumer App Study",
      currency: "EUR",
    });

    const responses = [
      { tooCheap: 10, cheap: 20, expensive: 30, tooExpensive: 40 },
      { tooCheap: 15, cheap: 25, expensive: 35, tooExpensive: 45 },
      { tooCheap: 20, cheap: 30, expensive: 40, tooExpensive: 50 },
      { tooCheap: 25, cheap: 35, expensive: 45, tooExpensive: 55 },
    ];

    for (const response of responses) {
      service.submitResponse("tenant-beta", study.id, response);
    }

    const analysis = service.analyzeStudy("tenant-beta", study.id);
    expect(analysis.intersections.pmc).toBeLessThanOrEqual(analysis.intersections.opp);
    expect(analysis.intersections.opp).toBeLessThanOrEqual(analysis.intersections.pme);
    expect(analysis.intersections.pmc).toBeLessThanOrEqual(analysis.intersections.idp);
    expect(analysis.intersections.idp).toBeLessThanOrEqual(analysis.intersections.pme);
    expect(analysis.acceptablePriceRange.min).toBe(analysis.intersections.pmc);
    expect(analysis.acceptablePriceRange.max).toBe(analysis.intersections.pme);
  });

  test("enforces strict tenant isolation on getStudy, submitResponse, analyzeStudy, and listStudies", () => {
    const service = createVanWestendorpService();
    const studyA = service.createStudy("tenant-a", { name: "Tenant A Study" });
    const studyB = service.createStudy("tenant-b", { name: "Tenant B Study" });

    expect(service.listStudies("tenant-a").map((s) => s.id)).toEqual([studyA.id]);
    expect(service.listStudies("tenant-b").map((s) => s.id)).toEqual([studyB.id]);

    expect(() => service.getStudy("tenant-b", studyA.id)).toThrow(VanWestendorpCrossTenantError);
    expect(() =>
      service.submitResponse("tenant-b", studyA.id, {
        tooCheap: 5,
        cheap: 10,
        expensive: 20,
        tooExpensive: 30,
      })
    ).toThrow(VanWestendorpCrossTenantError);
    expect(() => service.analyzeStudy("tenant-b", studyA.id)).toThrow(VanWestendorpCrossTenantError);
  });

  test("handles edge cases including single-point responses, empty study analysis, missing studies, and deterministic FNV-1a hashing", () => {
    const service = createVanWestendorpService();
    const emptyStudy = service.createStudy("tenant-edge", {
      name: "Edge Study",
    });

    expect(() => service.analyzeStudy("tenant-edge", emptyStudy.id)).toThrow(VanWestendorpValidationError);
    expect(() => service.getStudy("tenant-edge", "vw_missing")).toThrow(VanWestendorpNotFoundError);

    service.submitResponse("tenant-edge", emptyStudy.id, {
      tooCheap: 49,
      cheap: 49,
      expensive: 49,
      tooExpensive: 49,
    });
    const singlePointAnalysis = service.analyzeStudy("tenant-edge", emptyStudy.id);
    expect(singlePointAnalysis.intersections).toEqual({
      pmc: 49,
      pme: 49,
      opp: 49,
      idp: 49,
    });
    expect(singlePointAnalysis.acceptablePriceRange).toEqual({
      min: 49,
      max: 49,
    });

    const hash1 = fnv1aHex("van-westendorp-r22-f51");
    const hash2 = fnv1aHex("van-westendorp-r22-f51");
    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(8);
  });
});
