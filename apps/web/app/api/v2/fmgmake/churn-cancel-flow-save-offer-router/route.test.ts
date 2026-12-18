import { beforeEach, describe, expect, test } from "vitest";
import { resetChurnCancelRouterForTests } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/churn-cancel-flow-save-offer-router";

interface ApiOfferResponse {
  readonly ok: boolean;
  readonly code?: string;
  readonly entry?: {
    readonly offerId: string;
    readonly status: string;
    readonly r38ReasonTag: string;
    readonly abuseGuardTriggered: boolean;
    readonly routedOffer: {
      readonly actionType: string;
    };
  };
  readonly event?: {
    readonly eventType: string;
    readonly proceedToCancel: boolean;
  };
  readonly metrics?: {
    readonly totalSessions: number;
    readonly totalAccepted: number;
    readonly totalDeclined: number;
    readonly abuseGuardBlockedCount: number;
    readonly saveConversionRate: number;
  };
  readonly entries?: readonly { readonly offerId: string }[];
}

describe("churn-cancel-flow-save-offer-router route", () => {
  beforeEach(() => {
    resetChurnCancelRouterForTests(() => new Date("2026-06-01T12:00:00.000Z"));
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-1",
          subscriptionId: "sub-1",
          cancelReason: "too_expensive",
        }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("routes save offer via POST, accepts it, and enforces 1x/year abuse guard on repeat request", async () => {
    const routeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-100",
          subscriptionId: "sub-100",
          cancelReason: "too_expensive",
          r38ReasonTag: "R38_PRICE_INCREASE",
          occurredAt: "2026-06-01T12:00:00.000Z",
        }),
      })
    );
    expect(routeRes.status).toBe(201);
    const routedBody = (await routeRes.json()) as ApiOfferResponse;
    expect(routedBody.ok).toBe(true);
    expect(routedBody.entry?.routedOffer.actionType).toBe("discount_pct");
    expect(routedBody.entry?.r38ReasonTag).toBe("R38_PRICE_INCREASE");
    expect(routedBody.event?.eventType).toBe("churn.save_offer.routed");

    const offerId = routedBody.entry?.offerId;
    expect(offerId).toBeDefined();

    const acceptRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: JSON.stringify({
          action: "accept_offer",
          offerId,
          decisionActor: "owner-1",
          decidedAt: "2026-06-01T12:05:00.000Z",
        }),
      })
    );
    expect(acceptRes.status).toBe(200);
    const acceptedBody = (await acceptRes.json()) as ApiOfferResponse;
    expect(acceptedBody.entry?.status).toBe("accepted");
    expect(acceptedBody.event?.eventType).toBe("churn.save_offer.accepted");

    const repeatRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-100",
          subscriptionId: "sub-100",
          cancelReason: "too_expensive",
          occurredAt: "2026-09-01T12:00:00.000Z",
        }),
      })
    );
    expect(repeatRes.status).toBe(201);
    const repeatBody = (await repeatRes.json()) as ApiOfferResponse;
    expect(repeatBody.entry?.abuseGuardTriggered).toBe(true);
    expect(repeatBody.entry?.routedOffer.actionType).toBe("concierge_call");
  });

  test("returns 403 on cross-tenant GET lookup, cross-tenant POST decision, and mismatched tenantId payload", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-200",
          subscriptionId: "sub-200",
          cancelReason: "seasonal_pause",
        }),
      })
    );
    const createdBody = (await createRes.json()) as ApiOfferResponse;
    const offerId = createdBody.entry?.offerId ?? "";

    const crossGetRes = await GET(
      new Request(`${BASE_URL}?offerId=${encodeURIComponent(offerId)}`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-b" },
      })
    );
    expect(crossGetRes.status).toBe(403);

    const crossPostRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-b",
        },
        body: JSON.stringify({
          action: "accept_offer",
          offerId,
        }),
      })
    );
    expect(crossPostRes.status).toBe(403);

    const mismatchedTenantRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: JSON.stringify({
          tenantId: "tenant-b",
          action: "route_offer",
          accountId: "acct-200",
          subscriptionId: "sub-200",
          cancelReason: "low_usage",
        }),
      })
    );
    expect(mismatchedTenantRes.status).toBe(403);
  });

  test("handles decline_offer and returns ledger and conversion rate metrics via GET", async () => {
    const firstRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-metrics",
        },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-1",
          subscriptionId: "sub-1",
          cancelReason: "too_expensive",
        }),
      })
    );
    const firstBody = (await firstRes.json()) as ApiOfferResponse;

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-metrics",
        },
        body: JSON.stringify({
          action: "accept_offer",
          offerId: firstBody.entry?.offerId,
        }),
      })
    );

    const secondRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-metrics",
        },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-2",
          subscriptionId: "sub-2",
          cancelReason: "low_usage",
        }),
      })
    );
    const secondBody = (await secondRes.json()) as ApiOfferResponse;

    const declineRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-metrics",
        },
        body: JSON.stringify({
          action: "decline_offer",
          offerId: secondBody.entry?.offerId,
          decisionNote: "Customer wants full cancellation",
        }),
      })
    );
    expect(declineRes.status).toBe(200);
    const declineBody = (await declineRes.json()) as ApiOfferResponse;
    expect(declineBody.entry?.status).toBe("declined");
    expect(declineBody.event?.proceedToCancel).toBe(true);

    const metricsRes = await GET(
      new Request(`${BASE_URL}?view=metrics`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-metrics" },
      })
    );
    expect(metricsRes.status).toBe(200);
    const metricsBody = (await metricsRes.json()) as ApiOfferResponse;
    expect(metricsBody.metrics?.totalSessions).toBe(2);
    expect(metricsBody.metrics?.totalAccepted).toBe(1);
    expect(metricsBody.metrics?.totalDeclined).toBe(1);
    expect(metricsBody.metrics?.saveConversionRate).toBe(0.5);

    const ledgerRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-metrics" },
      })
    );
    expect(ledgerRes.status).toBe(200);
    const ledgerBody = (await ledgerRes.json()) as ApiOfferResponse;
    expect(ledgerBody.entries).toHaveLength(2);
  });

  test("returns 400 on invalid cancelReason or malformed JSON body", async () => {
    const invalidReasonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: JSON.stringify({
          action: "route_offer",
          accountId: "acct-1",
          subscriptionId: "sub-1",
          cancelReason: "not_a_real_reason",
        }),
      })
    );
    expect(invalidReasonRes.status).toBe(400);

    const malformedJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
        },
        body: "{bad-json",
      })
    );
    expect(malformedJsonRes.status).toBe(400);
  });
});
