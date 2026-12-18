import { describe, expect, test } from "vitest";
import { QuotaWaitlistError, ResponseQuotaWaitlistService } from "./index";

describe("ResponseQuotaWaitlistService", () => {
  test("enforces atomic quota limits under concurrent reservations with zero over-quota payouts", async () => {
    const service = new ResponseQuotaWaitlistService(() => new Date("2026-12-18T10:00:00.000Z"));
    service.createCampaign("tenant-a", {
      campaignId: "camp-atomic",
      globalLimit: 3,
      overflowMode: "waitlist",
    });

    const attempts = Array.from({ length: 8 }, (_, index) =>
      Promise.resolve().then(() =>
        service.reserveQuota("tenant-a", {
          campaignId: "camp-atomic",
          submissionKey: `sub-${String(index + 1)}`,
          respondentId: `resp-${String(index + 1)}`,
        })
      )
    );

    const results = await Promise.all(attempts);
    const reserved = results.filter((item) => item.outcome === "reserved");
    const waitlisted = results.filter((item) => item.outcome === "waitlisted");

    expect(reserved).toHaveLength(3);
    expect(waitlisted).toHaveLength(5);

    const snapshot = service.getCampaign("tenant-a", "camp-atomic");
    expect(snapshot.globalRemaining).toBe(0);
    expect(snapshot.globalReservedCount).toBe(3);
    expect(snapshot.waitlistCount).toBe(5);
  });

  test("deduplicates repeated submissionKey calls idempotently without extra decrement", () => {
    const service = new ResponseQuotaWaitlistService(() => new Date("2026-12-18T10:05:00.000Z"));
    service.createCampaign("tenant-a", {
      campaignId: "camp-idem",
      globalLimit: 2,
      overflowMode: "waitlist",
    });

    const first = service.reserveQuota("tenant-a", {
      campaignId: "camp-idem",
      submissionKey: "sub-dup",
      respondentId: "resp-1",
    });
    const replay = service.reserveQuota("tenant-a", {
      campaignId: "camp-idem",
      submissionKey: "sub-dup",
      respondentId: "resp-1",
    });

    expect(first.outcome).toBe("reserved");
    expect(first.idempotentReplay).toBe(false);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.reservation.reservationId).toBe(first.reservation.reservationId);
    expect(replay.globalRemaining).toBe(1);
    expect(service.getCampaign("tenant-a", "camp-idem").globalRemaining).toBe(1);
  });

  test("enforces per-segment quotas without decrementing global quota on segment overflow", () => {
    const service = new ResponseQuotaWaitlistService(() => new Date("2026-12-18T10:10:00.000Z"));
    service.createCampaign("tenant-a", {
      campaignId: "camp-seg",
      globalLimit: 5,
      overflowMode: "redirect",
      fallbackRedirectUrl: "https://example.com/campaign-full",
      segments: [
        {
          segmentKey: "us-enterprise",
          limit: 1,
          fallbackRedirectUrl: "https://example.com/us-enterprise-full",
        },
        {
          segmentKey: "eu-smb",
          limit: 2,
        },
      ],
    });

    const usFirst = service.reserveQuota("tenant-a", {
      campaignId: "camp-seg",
      submissionKey: "sub-us-1",
      respondentId: "resp-us-1",
      segmentKey: "us-enterprise",
    });
    expect(usFirst.outcome).toBe("reserved");
    expect(usFirst.segmentRemaining).toBe(0);
    expect(usFirst.globalRemaining).toBe(4);
    expect(usFirst.emittedWebhooks).toHaveLength(1);
    expect(usFirst.emittedWebhooks[0]?.eventType).toBe("quota.reached");
    expect(usFirst.emittedWebhooks[0]?.scope).toBe("segment");
    expect(usFirst.emittedWebhooks[0]?.segmentKey).toBe("us-enterprise");
    expect(usFirst.emittedWebhooks[0]?.payloadHash).toHaveLength(8);

    const usSecond = service.reserveQuota("tenant-a", {
      campaignId: "camp-seg",
      submissionKey: "sub-us-2",
      respondentId: "resp-us-2",
      segmentKey: "us-enterprise",
    });
    expect(usSecond.outcome).toBe("redirected");
    expect(usSecond.redirectUrl).toBe("https://example.com/us-enterprise-full");
    expect(usSecond.globalRemaining).toBe(4);

    const euFirst = service.reserveQuota("tenant-a", {
      campaignId: "camp-seg",
      submissionKey: "sub-eu-1",
      respondentId: "resp-eu-1",
      segmentKey: "eu-smb",
    });
    expect(euFirst.outcome).toBe("reserved");
    expect(euFirst.segmentRemaining).toBe(1);
    expect(euFirst.globalRemaining).toBe(3);
  });

  test("routes overflow to ordered FIFO waitlist and promotes next eligible entry on release", () => {
    const service = new ResponseQuotaWaitlistService(() => new Date("2026-12-18T10:15:00.000Z"));
    service.createCampaign("tenant-a", {
      campaignId: "camp-wl",
      globalLimit: 1,
      overflowMode: "waitlist",
      autoPromoteWaitlist: true,
    });

    const first = service.reserveQuota("tenant-a", {
      campaignId: "camp-wl",
      submissionKey: "sub-1",
      respondentId: "resp-1",
    });
    const second = service.reserveQuota("tenant-a", {
      campaignId: "camp-wl",
      submissionKey: "sub-2",
      respondentId: "resp-2",
    });
    const third = service.reserveQuota("tenant-a", {
      campaignId: "camp-wl",
      submissionKey: "sub-3",
      respondentId: "resp-3",
    });

    expect(first.outcome).toBe("reserved");
    expect(second.outcome).toBe("waitlisted");
    expect(second.waitlistPosition).toBe(1);
    expect(third.outcome).toBe("waitlisted");
    expect(third.waitlistPosition).toBe(2);

    const releaseResult = service.releaseReservation("tenant-a", {
      campaignId: "camp-wl",
      submissionKey: "sub-1",
    });
    expect(releaseResult.released).toBe(true);
    expect(releaseResult.promotedEntry?.submissionKey).toBe("sub-2");
    expect(releaseResult.promotedEntry?.status).toBe("promoted");
    expect(releaseResult.promotedReservation?.status).toBe("reserved");
    expect(releaseResult.globalRemaining).toBe(0);

    const waitlist = service.getWaitlist("tenant-a", "camp-wl");
    const waitingEntries = waitlist.filter((entry) => entry.status === "waiting");
    expect(waitingEntries).toHaveLength(1);
    expect(waitingEntries[0]?.submissionKey).toBe("sub-3");
    expect(waitingEntries[0]?.position).toBe(1);
  });

  test("releases reservation without waitlist promotion when promoteWaitlist is false", () => {
    const service = new ResponseQuotaWaitlistService(() => new Date("2026-12-18T10:20:00.000Z"));
    service.createCampaign("tenant-a", {
      campaignId: "camp-no-promote",
      globalLimit: 1,
      overflowMode: "waitlist",
      autoPromoteWaitlist: true,
    });

    service.reserveQuota("tenant-a", {
      campaignId: "camp-no-promote",
      submissionKey: "sub-1",
      respondentId: "resp-1",
    });
    service.reserveQuota("tenant-a", {
      campaignId: "camp-no-promote",
      submissionKey: "sub-2",
      respondentId: "resp-2",
    });

    const released = service.releaseReservation("tenant-a", {
      campaignId: "camp-no-promote",
      submissionKey: "sub-1",
      promoteWaitlist: false,
    });
    expect(released.released).toBe(true);
    expect(released.promotedEntry).toBeNull();
    expect(released.globalRemaining).toBe(1);
  });

  test("isolates campaigns across tenants with 403 FORBIDDEN_TENANT", () => {
    const service = new ResponseQuotaWaitlistService(() => new Date("2026-12-18T10:25:00.000Z"));
    service.createCampaign("tenant-alpha", {
      campaignId: "camp-private",
      globalLimit: 2,
      overflowMode: "waitlist",
    });

    let caughtError: unknown = null;
    try {
      service.reserveQuota("tenant-beta", {
        campaignId: "camp-private",
        submissionKey: "sub-x",
        respondentId: "resp-x",
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(QuotaWaitlistError);
    if (caughtError instanceof QuotaWaitlistError) {
      expect(caughtError.statusCode).toBe(403);
      expect(caughtError.code).toBe("FORBIDDEN_TENANT");
    }
  });
});
