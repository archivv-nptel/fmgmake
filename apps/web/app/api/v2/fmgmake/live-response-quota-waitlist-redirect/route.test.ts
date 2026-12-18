import { beforeEach, describe, expect, test } from "vitest";
import { resetResponseQuotaWaitlistService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://api.example.com/api/v2/fmgmake/live-response-quota-waitlist-redirect";

function buildPostRequest(body: Record<string, unknown>, tenantId?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function buildGetRequest(query: string, tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(`${BASE_URL}${query}`, { method: "GET", headers });
}

describe("live-response-quota-waitlist-redirect route", () => {
  beforeEach(() => {
    resetResponseQuotaWaitlistService();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(buildGetRequest(""));
    const postRes = await POST(buildPostRequest({ action: "reserve" }));

    expect(getRes.status).toBe(401);
    expect(postRes.status).toBe(401);
  });

  test("configures campaign, reserves quota, queues waitlist, and emits R03 quota.reached webhook", async () => {
    const configureRes = await POST(
      buildPostRequest(
        {
          action: "configure",
          campaignId: "camp-http-1",
          globalLimit: 1,
          overflowMode: "waitlist",
        },
        "tenant-1"
      )
    );
    expect(configureRes.status).toBe(201);

    const firstRes = await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-1",
          submissionKey: "sub-1",
          respondentId: "resp-1",
        },
        "tenant-1"
      )
    );
    expect(firstRes.status).toBe(200);
    const firstPayload: unknown = await firstRes.json();
    expect(firstPayload).toMatchObject({
      outcome: "reserved",
      globalRemaining: 0,
      idempotentReplay: false,
    });

    const secondRes = await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-1",
          submissionKey: "sub-2",
          respondentId: "resp-2",
        },
        "tenant-1"
      )
    );
    expect(secondRes.status).toBe(200);
    const secondPayload: unknown = await secondRes.json();
    expect(secondPayload).toMatchObject({
      outcome: "waitlisted",
      waitlistPosition: 1,
    });

    const webhooksRes = await POST(
      buildPostRequest({ action: "webhooks", campaignId: "camp-http-1" }, "tenant-1")
    );
    expect(webhooksRes.status).toBe(200);
    const webhooksPayload: unknown = await webhooksRes.json();
    expect(webhooksPayload).toMatchObject({
      campaignId: "camp-http-1",
      webhooks: [
        expect.objectContaining({
          eventType: "quota.reached",
          schemaVersion: "r03.v1",
          scope: "global",
        }),
      ],
    });
  });

  test("handles idempotent submissionKey replay over HTTP without extra decrement", async () => {
    await POST(
      buildPostRequest(
        {
          action: "configure",
          campaignId: "camp-http-idem",
          globalLimit: 2,
          overflowMode: "waitlist",
        },
        "tenant-1"
      )
    );

    const firstRes = await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-idem",
          submissionKey: "sub-same",
          respondentId: "resp-1",
        },
        "tenant-1"
      )
    );
    const replayRes = await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-idem",
          submissionKey: "sub-same",
          respondentId: "resp-1",
        },
        "tenant-1"
      )
    );

    expect(firstRes.status).toBe(200);
    expect(replayRes.status).toBe(200);
    const replayPayload: unknown = await replayRes.json();
    expect(replayPayload).toMatchObject({
      outcome: "reserved",
      idempotentReplay: true,
      globalRemaining: 1,
    });
  });

  test("routes segment overflow to fallbackRedirectUrl in redirect mode", async () => {
    await POST(
      buildPostRequest(
        {
          action: "configure",
          campaignId: "camp-http-redirect",
          globalLimit: 5,
          overflowMode: "redirect",
          fallbackRedirectUrl: "https://example.com/global-full",
          segments: [
            {
              segmentKey: "apac-pro",
              limit: 1,
              fallbackRedirectUrl: "https://example.com/apac-full",
            },
          ],
        },
        "tenant-1"
      )
    );

    await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-redirect",
          submissionKey: "sub-apac-1",
          respondentId: "resp-1",
          segmentKey: "apac-pro",
        },
        "tenant-1"
      )
    );

    const overflowRes = await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-redirect",
          submissionKey: "sub-apac-2",
          respondentId: "resp-2",
          segmentKey: "apac-pro",
        },
        "tenant-1"
      )
    );
    expect(overflowRes.status).toBe(200);
    const overflowPayload: unknown = await overflowRes.json();
    expect(overflowPayload).toMatchObject({
      outcome: "redirected",
      redirectUrl: "https://example.com/apac-full",
      globalRemaining: 4,
    });
  });

  test("releases reservation, promotes next waitlisted entry, and returns state on GET", async () => {
    await POST(
      buildPostRequest(
        {
          action: "configure",
          campaignId: "camp-http-release",
          globalLimit: 1,
          overflowMode: "waitlist",
        },
        "tenant-1"
      )
    );

    await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-release",
          submissionKey: "sub-1",
          respondentId: "resp-1",
        },
        "tenant-1"
      )
    );
    await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-http-release",
          submissionKey: "sub-2",
          respondentId: "resp-2",
        },
        "tenant-1"
      )
    );

    const releaseRes = await POST(
      buildPostRequest(
        {
          action: "release",
          campaignId: "camp-http-release",
          submissionKey: "sub-1",
        },
        "tenant-1"
      )
    );
    expect(releaseRes.status).toBe(200);
    const releasePayload: unknown = await releaseRes.json();
    expect(releasePayload).toMatchObject({
      released: true,
      promotedEntry: expect.objectContaining({
        submissionKey: "sub-2",
        status: "promoted",
      }),
    });

    const getRes = await GET(buildGetRequest("?campaignId=camp-http-release", "tenant-1"));
    expect(getRes.status).toBe(200);
    const getPayload: unknown = await getRes.json();
    expect(getPayload).toMatchObject({
      campaign: expect.objectContaining({
        campaignId: "camp-http-release",
        globalRemaining: 0,
        waitlistCount: 0,
      }),
    });
  });

  test("enforces multi-tenant isolation with 403 on cross-tenant GET and POST", async () => {
    await POST(
      buildPostRequest(
        {
          action: "configure",
          campaignId: "camp-tenant-secret",
          globalLimit: 2,
          overflowMode: "waitlist",
        },
        "tenant-owner"
      )
    );

    const crossGet = await GET(buildGetRequest("?campaignId=camp-tenant-secret", "tenant-intruder"));
    const crossPost = await POST(
      buildPostRequest(
        {
          action: "reserve",
          campaignId: "camp-tenant-secret",
          submissionKey: "sub-intruder",
          respondentId: "resp-intruder",
        },
        "tenant-intruder"
      )
    );

    expect(crossGet.status).toBe(403);
    expect(crossPost.status).toBe(403);
  });
});
