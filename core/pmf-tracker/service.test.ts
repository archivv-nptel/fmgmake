import { describe, expect, test } from "vitest";
import {
  PMF_BENCHMARK_PCT,
  PmfConflictError,
  type PmfDisappointmentChoice,
  PmfForbiddenError,
  PmfValidationError,
  createPmfTrackerStore,
  fnv1aHex,
} from "./index";

describe("core/pmf-tracker service", () => {
  test("creates tenant-scoped campaigns and lists them in chronological order", () => {
    const store = createPmfTrackerStore();
    const second = store.createCampaign({
      tenantId: "tenant-a",
      name: "Q2 Pulse",
      samplingRate: 0.3,
      nowIso: "2026-06-01T00:00:00.000Z",
    });
    const first = store.createCampaign({
      tenantId: "tenant-a",
      name: "Q1 Pulse",
      samplingRate: 0.25,
      nowIso: "2026-03-01T00:00:00.000Z",
    });
    store.createCampaign({
      tenantId: "tenant-b",
      name: "Tenant B Pulse",
      nowIso: "2026-04-01T00:00:00.000Z",
    });

    const listedA = store.listCampaigns("tenant-a");
    expect(listedA).toHaveLength(2);
    expect(listedA[0]?.id).toBe(first.id);
    expect(listedA[1]?.id).toBe(second.id);

    const listedB = store.listCampaigns("tenant-b");
    expect(listedB).toHaveLength(1);
    expect(listedB[0]?.name).toBe("Tenant B Pulse");
  });

  test("calculates 40% benchmark accurately excluding no_longer_use while reporting raw PMF %", () => {
    const store = createPmfTrackerStore();
    const campaign = store.createCampaign({
      tenantId: "tenant-a",
      name: "Core PMF",
      nowIso: "2026-01-01T00:00:00.000Z",
    });

    const choices: PmfDisappointmentChoice[] = [
      "very_disappointed",
      "very_disappointed",
      "somewhat_disappointed",
      "somewhat_disappointed",
      "not_disappointed",
      "no_longer_use",
    ];

    choices.forEach((choice, idx) => {
      store.recordResponse({
        tenantId: "tenant-a",
        campaignId: campaign.id,
        userId: `user-${idx + 1}`,
        choice,
        cohort: "2026-Q1",
        submittedAt: "2026-02-10T10:00:00.000Z",
      });
    });

    const report = store.getCohortReport({
      tenantId: "tenant-a",
      campaignId: campaign.id,
    });

    // 2 very_disappointed out of 5 active = 40%; out of 6 total = 33.33%
    expect(report.overall.totalResponses).toBe(6);
    expect(report.overall.eligibleResponses).toBe(5);
    expect(report.overall.pmfScorePct).toBe(40);
    expect(report.overall.rawPmfScorePct).toBe(33.33);
    expect(report.overall.benchmarkPct).toBe(PMF_BENCHMARK_PCT);
    expect(report.overall.meetsBenchmark).toBe(true);
    expect(report.overall.gapToBenchmarkPct).toBe(0);
    expect(report.overall.status).toBe("achieved");
  });

  test("classifies approaching (25-39.99%) and pre_pmf (<25%) statuses", () => {
    const store = createPmfTrackerStore();
    const approachingCampaign = store.createCampaign({
      tenantId: "tenant-a",
      name: "Approaching",
    });
    const approachingChoices: PmfDisappointmentChoice[] = [
      "very_disappointed",
      "somewhat_disappointed",
      "not_disappointed",
    ];
    approachingChoices.forEach((choice, idx) => {
      store.recordResponse({
        tenantId: "tenant-a",
        campaignId: approachingCampaign.id,
        userId: `u-a-${idx}`,
        choice,
        submittedAt: "2026-03-01T00:00:00.000Z",
      });
    });

    const approachingReport = store.getCohortReport({
      tenantId: "tenant-a",
      campaignId: approachingCampaign.id,
    });
    expect(approachingReport.overall.pmfScorePct).toBe(33.33);
    expect(approachingReport.overall.status).toBe("approaching");
    expect(approachingReport.overall.meetsBenchmark).toBe(false);
    expect(approachingReport.overall.gapToBenchmarkPct).toBe(6.67);

    const prePmfCampaign = store.createCampaign({
      tenantId: "tenant-a",
      name: "Pre PMF",
    });
    const preChoices: PmfDisappointmentChoice[] = [
      "very_disappointed",
      "somewhat_disappointed",
      "not_disappointed",
      "not_disappointed",
      "not_disappointed",
    ];
    preChoices.forEach((choice, idx) => {
      store.recordResponse({
        tenantId: "tenant-a",
        campaignId: prePmfCampaign.id,
        userId: `u-p-${idx}`,
        choice,
        submittedAt: "2026-03-01T00:00:00.000Z",
      });
    });

    const preReport = store.getCohortReport({
      tenantId: "tenant-a",
      campaignId: prePmfCampaign.id,
    });
    expect(preReport.overall.pmfScorePct).toBe(20);
    expect(preReport.overall.status).toBe("pre_pmf");
    expect(preReport.overall.gapToBenchmarkPct).toBe(20);
  });

  test("evaluates deterministic FNV-1a cohort sampling and enforces eligibility guardrails", () => {
    const store = createPmfTrackerStore();
    const campaign = store.createCampaign({
      tenantId: "tenant-a",
      name: "Biased Guardrail Test",
      samplingRate: 0.5,
      minAccountAgeDays: 14,
      minSessions: 3,
      cooldownDays: 60,
    });

    const firstEval = store.evaluateSamplingEligibility({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "user-42",
      accountAgeDays: 30,
      sessionCount: 10,
      nowIso: "2026-05-01T00:00:00.000Z",
    });
    const repeatEval = store.evaluateSamplingEligibility({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "user-42",
      accountAgeDays: 30,
      sessionCount: 10,
      nowIso: "2026-05-01T00:00:00.000Z",
    });

    expect(firstEval.hashHex).toBe(fnv1aHex(`user-42:${campaign.id}`));
    expect(firstEval.selected).toBe(repeatEval.selected);
    expect(firstEval.bucketPct).toBe(repeatEval.bucketPct);

    const tooNew = store.evaluateSamplingEligibility({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "user-new",
      accountAgeDays: 5,
      sessionCount: 10,
    });
    expect(tooNew.eligible).toBe(false);
    expect(tooNew.reason).toBe("account_too_new");

    const lowSessions = store.evaluateSamplingEligibility({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "user-low",
      accountAgeDays: 30,
      sessionCount: 1,
    });
    expect(lowSessions.eligible).toBe(false);
    expect(lowSessions.reason).toBe("insufficient_sessions");

    const inCooldown = store.evaluateSamplingEligibility({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "user-cool",
      accountAgeDays: 30,
      sessionCount: 5,
      lastSurveyedAt: "2026-04-15T00:00:00.000Z",
      nowIso: "2026-05-01T00:00:00.000Z",
    });
    expect(inCooldown.eligible).toBe(false);
    expect(inCooldown.reason).toBe("in_cooldown");

    // Verify statistical distribution across 200 users stays balanced around 50%
    const sampleResults = Array.from({ length: 200 }, (_, idx) =>
      store.evaluateSamplingEligibility({
        tenantId: "tenant-a",
        campaignId: campaign.id,
        userId: `cohort-user-${idx}`,
        accountAgeDays: 45,
        sessionCount: 8,
      })
    );
    const selectedCount = sampleResults.filter((item) => item.selected).length;
    expect(selectedCount).toBeGreaterThan(60);
    expect(selectedCount).toBeLessThan(140);
  });

  test("builds cohort & period breakdowns and R38 HXC segment summary", () => {
    const store = createPmfTrackerStore();
    const campaign = store.createCampaign({
      tenantId: "tenant-a",
      name: "HXC Analysis",
    });

    store.recordResponse({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "u1",
      choice: "very_disappointed",
      cohort: "enterprise",
      segment: "product_leader",
      primaryBenefit: "Faster workflow",
      idealUserDescription: "Growth PMs",
      submittedAt: "2026-01-15T00:00:00.000Z",
    });
    store.recordResponse({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "u2",
      choice: "very_disappointed",
      cohort: "enterprise",
      segment: "product_leader",
      primaryBenefit: "Faster workflow",
      idealUserDescription: "Growth PMs",
      submittedAt: "2026-02-15T00:00:00.000Z",
    });
    store.recordResponse({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "u3",
      choice: "somewhat_disappointed",
      cohort: "self-serve",
      segment: "founder",
      improvementSuggestion: "Better mobile offline mode",
      submittedAt: "2026-02-20T00:00:00.000Z",
    });
    store.recordResponse({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "u4",
      choice: "not_disappointed",
      cohort: "self-serve",
      segment: "founder",
      submittedAt: "2026-02-21T00:00:00.000Z",
    });

    const report = store.getCohortReport({
      tenantId: "tenant-a",
      campaignId: campaign.id,
    });

    expect(report.byCohort.map((c) => c.cohort)).toEqual(["enterprise", "self-serve"]);
    expect(report.byCohort[0]?.pmfScorePct).toBe(100);
    expect(report.byCohort[1]?.pmfScorePct).toBe(0);

    expect(report.byPeriod.map((p) => p.period)).toEqual(["2026-01", "2026-02"]);
    expect(report.hxcSummary.hxcCount).toBe(2);
    expect(report.hxcSummary.hxcShareOfActivePct).toBe(50);
    expect(report.hxcSummary.topSegments[0]).toEqual({
      segment: "product_leader",
      hxcCount: 2,
      shareOfHxcPct: 100,
      segmentEligibleResponses: 2,
      segmentPmfScorePct: 100,
    });
    expect(report.hxcSummary.topBenefits[0]).toEqual({
      label: "Faster workflow",
      count: 2,
    });
    expect(report.hxcSummary.topIdealUserProfiles[0]).toEqual({
      label: "Growth PMs",
      count: 2,
    });
    expect(report.hxcSummary.persuadableImprovements[0]).toEqual({
      label: "Better mobile offline mode",
      count: 1,
    });
  });

  test("enforces tenant isolation, duplicate response guard, and input validation", () => {
    const store = createPmfTrackerStore();
    const campaign = store.createCampaign({
      tenantId: "tenant-a",
      name: "Isolated Campaign",
    });

    expect(() =>
      store.getCohortReport({
        tenantId: "tenant-b",
        campaignId: campaign.id,
      })
    ).toThrow(PmfForbiddenError);

    expect(() =>
      store.recordResponse({
        tenantId: "tenant-b",
        campaignId: campaign.id,
        userId: "u1",
        choice: "very_disappointed",
      })
    ).toThrow(PmfForbiddenError);

    store.recordResponse({
      tenantId: "tenant-a",
      campaignId: campaign.id,
      userId: "u1",
      choice: "very_disappointed",
      period: "2026-03",
    });

    expect(() =>
      store.recordResponse({
        tenantId: "tenant-a",
        campaignId: campaign.id,
        userId: "u1",
        choice: "not_disappointed",
        period: "2026-03",
      })
    ).toThrow(PmfConflictError);

    expect(() =>
      store.createCampaign({
        tenantId: "tenant-a",
        name: "Invalid Rate",
        samplingRate: 1.5,
      })
    ).toThrow(PmfValidationError);
  });
});
