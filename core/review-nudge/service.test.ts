import { describe, expect, test } from "vitest";
import { ReviewNudgeError, ReviewNudgeService, buildReviewDeepLink, lintReviewNudgeCopy } from "./index";

describe("R22-F61 ReviewNudgeService", () => {
  test("routes NPS 9-10 promoters to prioritized deep-link and emits R03 + R26 metadata", () => {
    const service = new ReviewNudgeService();
    const config = service.createConfig({
      tenantId: "tenant-alpha",
      surveyId: "nps-q4",
      name: "Q4 Review Nudge",
      promptCopy:
        "Thanks for your feedback! Share an honest review of your experience on your preferred platform.",
      platforms: [
        { platform: "trustpilot", destinationId: "acme.example", priority: 2, enabled: true },
        { platform: "g2", destinationId: "acme-suite", priority: 1, enabled: true },
        { platform: "app_store", destinationId: "123456789", priority: 3, enabled: true },
        { platform: "play_store", destinationId: "com.acme.app", priority: 4, enabled: true },
      ],
    });

    const result = service.evaluateSurveyResponse({
      tenantId: "tenant-alpha",
      configId: config.id,
      respondentId: "user-100",
      npsScore: 10,
      evaluatedAt: "2026-12-18T10:00:00.000Z",
    });

    expect(result.segment).toBe("promoter");
    expect(result.branchAction).toBe("nudge_deep_link");
    expect(result.primaryDeepLink?.platform).toBe("g2");
    expect(result.primaryDeepLink?.url).toContain("https://www.g2.com/products/acme-suite/take_survey");
    expect(result.availableReviewLinks).toHaveLength(4);
    expect(result.nonPromoterAccessPreserved).toBe(true);
    expect(result.r03WebhookEvent.schemaVersion).toBe("r03.v1");
    expect(result.r03WebhookEvent.eventType).toBe("review_nudge.evaluated");
    expect(result.r03WebhookEvent.payload.ftcNonGatedVerified).toBe(true);
    expect(result.r26Tracking?.trackingSchema).toBe("r26.v1");
    expect(result.r26Tracking?.funnelStage).toBe("nudge_shown");
  });

  test("preserves unblocked public review links for passives and detractors under FTC non-gating rules", () => {
    const service = new ReviewNudgeService();
    const config = service.createConfig({
      tenantId: "tenant-alpha",
      surveyId: "nps-q4",
      name: "FTC Compliant Nudge",
      promptCopy: "Thank you for completing our survey. Share your honest review below.",
      platforms: [
        { platform: "app_store", destinationId: "99887766", priority: 1, enabled: true },
        { platform: "play_store", destinationId: "com.acme.mobile", priority: 2, enabled: true },
      ],
    });

    const detractorResult = service.evaluateSurveyResponse({
      tenantId: "tenant-alpha",
      configId: config.id,
      respondentId: "user-detractor",
      npsScore: 3,
      evaluatedAt: "2026-12-18T11:00:00.000Z",
    });

    const passiveResult = service.evaluateSurveyResponse({
      tenantId: "tenant-alpha",
      configId: config.id,
      respondentId: "user-passive",
      npsScore: 8,
      evaluatedAt: "2026-12-18T11:05:00.000Z",
    });

    expect(detractorResult.segment).toBe("detractor");
    expect(detractorResult.branchAction).toBe("feedback_with_open_review_access");
    expect(detractorResult.nonPromoterAccessPreserved).toBe(true);
    expect(detractorResult.availableReviewLinks).toHaveLength(2);
    expect(detractorResult.r26Tracking).toBeNull();

    expect(passiveResult.segment).toBe("passive");
    expect(passiveResult.branchAction).toBe("neutral_review_option");
    expect(passiveResult.availableReviewLinks).toHaveLength(2);
  });

  test("flags policy-violating phrasing and rejects review-gated or conditionally incentivized configs", () => {
    const lintResult = lintReviewNudgeCopy(
      "Please leave us a 5-star review only if you loved it, and get a gift card for a positive review!"
    );
    expect(lintResult.compliant).toBe(false);
    const ruleCodes = lintResult.violations.map((item) => item.ruleCode);
    expect(ruleCodes).toContain("FTC_STAR_SOLICITATION");
    expect(ruleCodes).toContain("FTC_CONDITIONAL_GATING");
    expect(ruleCodes).toContain("FTC_CONDITIONAL_INCENTIVE");

    const service = new ReviewNudgeService();
    expect(() =>
      service.createConfig({
        tenantId: "tenant-beta",
        surveyId: "nps-gated",
        name: "Invalid Gated Config",
        promptCopy: "Share an honest review of our product.",
        blockNonPromoters: true,
        incentiveOffered: true,
        incentiveConditionedOnPositiveRating: true,
        platforms: [{ platform: "g2", destinationId: "beta-app", priority: 1, enabled: true }],
      })
    ).toThrow(ReviewNudgeError);

    const complianceEvents = service.listWebhookEvents("tenant-beta");
    expect(complianceEvents).toHaveLength(1);
    expect(complianceEvents[0]?.eventType).toBe("review_nudge.compliance_blocked");
  });

  test("tracks R26 review velocity, conversion rates, and enforces cooldown suppression", () => {
    const service = new ReviewNudgeService();
    const config = service.createConfig({
      tenantId: "tenant-gamma",
      surveyId: "nps-velocity",
      name: "Velocity Tracker",
      promptCopy: "Share your honest review with the community.",
      cooldownDays: 14,
      platforms: [
        { platform: "trustpilot", destinationId: "gamma.io", priority: 1, enabled: true },
        { platform: "g2", destinationId: "gamma-platform", priority: 2, enabled: true },
      ],
    });

    const firstEval = service.evaluateSurveyResponse({
      tenantId: "tenant-gamma",
      configId: config.id,
      respondentId: "user-1",
      npsScore: 9,
      evaluatedAt: "2026-12-10T10:00:00.000Z",
    });
    expect(firstEval.suppressedByCooldown).toBe(false);

    const repeatEval = service.evaluateSurveyResponse({
      tenantId: "tenant-gamma",
      configId: config.id,
      respondentId: "user-1",
      npsScore: 10,
      evaluatedAt: "2026-12-15T10:00:00.000Z",
    });
    expect(repeatEval.suppressedByCooldown).toBe(true);
    expect(repeatEval.r26Tracking).toBeNull();

    service.recordConversionEvent({
      tenantId: "tenant-gamma",
      configId: config.id,
      respondentId: "user-1",
      platform: "trustpilot",
      segment: "promoter",
      stage: "deep_link_clicked",
      recordedAt: "2026-12-10T10:01:00.000Z",
    });

    const submission = service.recordConversionEvent({
      tenantId: "tenant-gamma",
      configId: config.id,
      respondentId: "user-1",
      platform: "trustpilot",
      segment: "promoter",
      stage: "review_submitted",
      recordedAt: "2026-12-10T10:05:00.000Z",
    });

    expect(submission.r03WebhookEvent.eventType).toBe("review_nudge.review_submitted");
    const metrics = service.getTrackingMetrics("tenant-gamma", config.id, 10);
    expect(metrics.totalEvaluations).toBe(2);
    expect(metrics.nudgesShown).toBe(1);
    expect(metrics.deepLinkClicks).toBe(1);
    expect(metrics.reviewsSubmitted).toBe(1);
    expect(metrics.clickThroughRate).toBe(1);
    expect(metrics.conversionRate).toBe(1);
    expect(metrics.reviewVelocityPerDay).toBe(0.1);
  });

  test("enforces strict multi-tenant isolation and builds platform-specific deep-links", () => {
    const service = new ReviewNudgeService();
    const config = service.createConfig({
      tenantId: "tenant-one",
      surveyId: "nps-iso",
      name: "Isolated Config",
      promptCopy: "We appreciate your honest review.",
      platforms: [{ platform: "play_store", destinationId: "com.tenant.one", priority: 1, enabled: true }],
    });

    expect(() =>
      service.evaluateSurveyResponse({
        tenantId: "tenant-two",
        configId: config.id,
        respondentId: "user-x",
        npsScore: 10,
      })
    ).toThrow(ReviewNudgeError);

    try {
      service.getConfigForTenant("tenant-two", config.id);
    } catch (error) {
      expect(error).toBeInstanceOf(ReviewNudgeError);
      if (error instanceof ReviewNudgeError) {
        expect(error.statusCode).toBe(403);
        expect(error.code).toBe("FORBIDDEN");
      }
    }

    const appStoreLink = buildReviewDeepLink(
      { platform: "app_store", destinationId: "5551234", priority: 1, enabled: true },
      "cfg_demo",
      "abcd1234"
    );
    expect(appStoreLink.url).toContain("https://apps.apple.com/app/id5551234?action=write-review");
    expect(appStoreLink.url).toContain("r26_ref=abcd1234");
  });
});
