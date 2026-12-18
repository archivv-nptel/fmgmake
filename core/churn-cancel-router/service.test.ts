import { describe, expect, test } from "vitest";
import { ChurnCancelRouterError, ChurnCancelRouterService, R03_R26_SCHEMA_VERSION, fnv1aHex } from "./index";

describe("ChurnCancelRouterService", () => {
  test("routes each exit survey cancel reason to the expected R20 billing action and preserves verbatim R38 reason tags", () => {
    const service = new ChurnCancelRouterService(() => new Date("2026-01-15T10:00:00.000Z"));

    const expensive = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-1",
      subscriptionId: "sub-1",
      cancelReason: "too_expensive",
      r38ReasonTag: "R38_CUSTOM_BUDGET_FREEZE",
      verbatimFeedback: "Q1 budget was cut by 30%",
    });
    expect(expensive.entry.routedOffer.actionType).toBe("discount_pct");
    expect(expensive.entry.routedOffer.billingAction.discountPct).toBe(25);
    expect(expensive.entry.routedOffer.billingAction.durationMonths).toBe(3);
    expect(expensive.entry.r38ReasonTag).toBe("R38_CUSTOM_BUDGET_FREEZE");
    expect(expensive.entry.verbatimFeedback).toBe("Q1 budget was cut by 30%");
    expect(expensive.entry.abuseGuardTriggered).toBe(false);

    const seasonal = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-2",
      subscriptionId: "sub-2",
      cancelReason: "seasonal_pause",
    });
    expect(seasonal.entry.routedOffer.actionType).toBe("pause_subscription");
    expect(seasonal.entry.routedOffer.billingAction.pauseDays).toBe(60);
    expect(seasonal.entry.r38ReasonTag).toBe("R38_SEASONAL_PAUSE");

    const lowUsage = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-3",
      subscriptionId: "sub-3",
      cancelReason: "low_usage",
    });
    expect(lowUsage.entry.routedOffer.actionType).toBe("downgrade_plan");
    expect(lowUsage.entry.routedOffer.billingAction.targetPlanTier).toBe("starter");

    const missingFeature = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-4",
      subscriptionId: "sub-4",
      cancelReason: "missing_feature",
    });
    expect(missingFeature.entry.routedOffer.actionType).toBe("concierge_call");
    expect(missingFeature.entry.routedOffer.billingAction.conciergeQueue).toBe("product_specialist");

    const competitor = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-5",
      subscriptionId: "sub-5",
      cancelReason: "switching_competitor",
    });
    expect(competitor.entry.routedOffer.actionType).toBe("discount_pct");
    expect(competitor.entry.routedOffer.billingAction.discountPct).toBe(30);

    const other = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-6",
      subscriptionId: "sub-6",
      cancelReason: "other",
    });
    expect(other.entry.routedOffer.actionType).toBe("none");
    expect(other.event.proceedToCancel).toBe(true);
  });

  test("enforces strict 1x/year R20 offer-abuse guard and routes repeat monetary or pause requests to non-monetary fallback", () => {
    const service = new ChurnCancelRouterService();

    const first = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-repeat",
      subscriptionId: "sub-repeat",
      cancelReason: "too_expensive",
      occurredAt: "2026-01-10T12:00:00.000Z",
    });
    expect(first.entry.routedOffer.actionType).toBe("discount_pct");

    service.acceptOffer({
      tenantId: "tenant-alpha",
      offerId: first.entry.offerId,
      decidedAt: "2026-01-10T12:05:00.000Z",
      decisionActor: "user-1",
    });

    const blockedDiscount = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-repeat",
      subscriptionId: "sub-repeat",
      cancelReason: "switching_competitor",
      occurredAt: "2026-06-15T12:00:00.000Z",
    });
    expect(blockedDiscount.entry.abuseGuardTriggered).toBe(true);
    expect(blockedDiscount.entry.routedOffer.actionType).toBe("concierge_call");
    expect(blockedDiscount.entry.routedOffer.billingAction.isMonetaryOrPause).toBe(false);
    expect(blockedDiscount.entry.abuseGuardDetails?.priorAcceptedOfferId).toBe(first.entry.offerId);
    expect(blockedDiscount.entry.abuseGuardDetails?.blockedActionType).toBe("discount_pct");
    expect(blockedDiscount.entry.abuseGuardDetails?.fallbackActionType).toBe("concierge_call");

    const blockedPause = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-repeat",
      subscriptionId: "sub-repeat",
      cancelReason: "seasonal_pause",
      occurredAt: "2026-08-20T12:00:00.000Z",
    });
    expect(blockedPause.entry.abuseGuardTriggered).toBe(true);
    expect(blockedPause.entry.routedOffer.actionType).toBe("none");
    expect(blockedPause.event.proceedToCancel).toBe(true);

    const eligibleAfterYear = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-repeat",
      subscriptionId: "sub-repeat",
      cancelReason: "too_expensive",
      occurredAt: "2027-01-11T12:05:00.000Z",
    });
    expect(eligibleAfterYear.entry.abuseGuardTriggered).toBe(false);
    expect(eligibleAfterYear.entry.routedOffer.actionType).toBe("discount_pct");
  });

  test("does not trigger abuse guard when a prior monetary offer was declined or when prior accepted offer was non-monetary", () => {
    const service = new ChurnCancelRouterService();

    const declinedDiscount = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-clean",
      subscriptionId: "sub-clean",
      cancelReason: "too_expensive",
      occurredAt: "2026-02-01T00:00:00.000Z",
    });
    service.declineOffer({
      tenantId: "tenant-alpha",
      offerId: declinedDiscount.entry.offerId,
      decidedAt: "2026-02-01T00:02:00.000Z",
    });

    const downgrade = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-clean",
      subscriptionId: "sub-clean",
      cancelReason: "low_usage",
      occurredAt: "2026-03-01T00:00:00.000Z",
    });
    service.acceptOffer({
      tenantId: "tenant-alpha",
      offerId: downgrade.entry.offerId,
      decidedAt: "2026-03-01T00:02:00.000Z",
    });

    const eligiblePause = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-clean",
      subscriptionId: "sub-clean",
      cancelReason: "seasonal_pause",
      occurredAt: "2026-04-01T00:00:00.000Z",
    });
    expect(eligiblePause.entry.abuseGuardTriggered).toBe(false);
    expect(eligiblePause.entry.routedOffer.actionType).toBe("pause_subscription");
  });

  test("records auditable ledger transitions and R03/R26 event payloads for acceptOffer and declineOffer", () => {
    const service = new ChurnCancelRouterService();

    const routed = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-audit",
      subscriptionId: "sub-audit",
      cancelReason: "too_expensive",
      r38ReasonTag: "R38_ANNUAL_RENEWAL_SHOCK",
      occurredAt: "2026-05-01T09:00:00.000Z",
    });
    expect(routed.event.schemaVersion).toBe(R03_R26_SCHEMA_VERSION);
    expect(routed.event.eventType).toBe("churn.save_offer.routed");
    expect(routed.event.payloadHash).toMatch(/^[0-9a-f]{8}$/);
    const initialHash = routed.entry.auditHash;

    const accepted = service.acceptOffer({
      tenantId: "tenant-alpha",
      offerId: routed.entry.offerId,
      decisionActor: "acct-owner",
      decisionNote: "Accepted 25% discount",
      decidedAt: "2026-05-01T09:05:00.000Z",
    });
    expect(accepted.entry.status).toBe("accepted");
    expect(accepted.entry.auditHash).not.toBe(initialHash);
    expect(accepted.entry.events).toHaveLength(2);
    expect(accepted.event.eventType).toBe("churn.save_offer.accepted");
    expect(accepted.event.proceedToCancel).toBe(false);

    expect(() =>
      service.declineOffer({
        tenantId: "tenant-alpha",
        offerId: routed.entry.offerId,
        decidedAt: "2026-05-01T09:10:00.000Z",
      })
    ).toThrow(ChurnCancelRouterError);

    const routedSecond = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "acct-decline",
      subscriptionId: "sub-decline",
      cancelReason: "missing_feature",
      occurredAt: "2026-05-02T09:00:00.000Z",
    });
    const declined = service.declineOffer({
      tenantId: "tenant-alpha",
      offerId: routedSecond.entry.offerId,
      decisionActor: "acct-owner",
      decidedAt: "2026-05-02T09:02:00.000Z",
    });
    expect(declined.entry.status).toBe("declined");
    expect(declined.event.eventType).toBe("churn.save_offer.declined");
    expect(declined.event.proceedToCancel).toBe(true);
  });

  test("enforces tenant isolation across ledger reads, decisions, and abuse-guard checks", () => {
    const service = new ChurnCancelRouterService();

    const alphaOffer = service.routeSaveOffer({
      tenantId: "tenant-alpha",
      accountId: "shared-acct-id",
      subscriptionId: "sub-1",
      cancelReason: "too_expensive",
      occurredAt: "2026-03-01T00:00:00.000Z",
    });
    service.acceptOffer({
      tenantId: "tenant-alpha",
      offerId: alphaOffer.entry.offerId,
      decidedAt: "2026-03-01T00:05:00.000Z",
    });

    expect(() => service.getLedgerEntry("tenant-beta", alphaOffer.entry.offerId)).toThrow(
      ChurnCancelRouterError
    );

    try {
      service.getLedgerEntry("tenant-beta", alphaOffer.entry.offerId);
    } catch (error) {
      expect(error).toBeInstanceOf(ChurnCancelRouterError);
      if (error instanceof ChurnCancelRouterError) {
        expect(error.code).toBe("FORBIDDEN_CROSS_TENANT");
        expect(error.httpStatus).toBe(403);
      }
    }

    const betaOffer = service.routeSaveOffer({
      tenantId: "tenant-beta",
      accountId: "shared-acct-id",
      subscriptionId: "sub-2",
      cancelReason: "too_expensive",
      occurredAt: "2026-03-02T00:00:00.000Z",
    });
    expect(betaOffer.entry.abuseGuardTriggered).toBe(false);
    expect(betaOffer.entry.routedOffer.actionType).toBe("discount_pct");
  });

  test("computes cancel-save conversion rate metrics accurately per tenant and reason", () => {
    const service = new ChurnCancelRouterService();

    const first = service.routeSaveOffer({
      tenantId: "tenant-metrics",
      accountId: "acct-1",
      subscriptionId: "sub-1",
      cancelReason: "too_expensive",
      occurredAt: "2026-04-01T10:00:00.000Z",
    });
    service.acceptOffer({
      tenantId: "tenant-metrics",
      offerId: first.entry.offerId,
      decidedAt: "2026-04-01T10:05:00.000Z",
    });

    const second = service.routeSaveOffer({
      tenantId: "tenant-metrics",
      accountId: "acct-2",
      subscriptionId: "sub-2",
      cancelReason: "too_expensive",
      occurredAt: "2026-04-02T10:00:00.000Z",
    });
    service.declineOffer({
      tenantId: "tenant-metrics",
      offerId: second.entry.offerId,
      decidedAt: "2026-04-02T10:05:00.000Z",
    });

    const third = service.routeSaveOffer({
      tenantId: "tenant-metrics",
      accountId: "acct-1",
      subscriptionId: "sub-1",
      cancelReason: "too_expensive",
      occurredAt: "2026-04-03T10:00:00.000Z",
    });
    expect(third.entry.abuseGuardTriggered).toBe(true);

    const fourth = service.routeSaveOffer({
      tenantId: "tenant-metrics",
      accountId: "acct-3",
      subscriptionId: "sub-3",
      cancelReason: "seasonal_pause",
      occurredAt: "2026-04-04T10:00:00.000Z",
    });
    service.acceptOffer({
      tenantId: "tenant-metrics",
      offerId: fourth.entry.offerId,
      decidedAt: "2026-04-04T10:05:00.000Z",
    });

    const metrics = service.getConversionMetrics("tenant-metrics");
    expect(metrics.totalSessions).toBe(4);
    expect(metrics.totalActionableOffers).toBe(4);
    expect(metrics.totalAccepted).toBe(2);
    expect(metrics.totalDeclined).toBe(1);
    expect(metrics.totalPending).toBe(1);
    expect(metrics.abuseGuardBlockedCount).toBe(1);
    expect(metrics.saveConversionRate).toBe(0.6667);
    expect(metrics.overallSaveRate).toBe(0.5);
    expect(metrics.byReason.too_expensive.offered).toBe(3);
    expect(metrics.byReason.too_expensive.accepted).toBe(1);
    expect(metrics.byReason.too_expensive.declined).toBe(1);
    expect(metrics.byReason.too_expensive.pending).toBe(1);
    expect(metrics.byReason.too_expensive.saveConversionRate).toBe(0.5);
    expect(metrics.byReason.seasonal_pause.saveConversionRate).toBe(1);
    expect(metrics.byActionType.discount_pct).toBe(2);
    expect(metrics.byActionType.concierge_call).toBe(1);
    expect(metrics.byActionType.pause_subscription).toBe(1);
  });

  test("produces deterministic pure-TS FNV-1a hex digests", () => {
    expect(fnv1aHex("r22-f54")).toBe(fnv1aHex("r22-f54"));
    expect(fnv1aHex("r22-f54")).toMatch(/^[0-9a-f]{8}$/);
    expect(fnv1aHex("r22-f54")).not.toBe(fnv1aHex("r22-f55"));
  });
});
