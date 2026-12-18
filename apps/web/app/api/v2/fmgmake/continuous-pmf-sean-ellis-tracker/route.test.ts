import { beforeEach, describe, expect, test } from "vitest";
import { defaultPmfTrackerStore } from "../../../../../../../core/pmf-tracker";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/continuous-pmf-sean-ellis-tracker";

function makeRequest(
  method: "GET" | "POST",
  options: {
    query?: string;
    tenantId?: string;
    body?: unknown;
  } = {}
): Request {
  const url = options.query ? `${BASE_URL}?${options.query}` : BASE_URL;
  const headers = new Headers();
  if (options.tenantId !== undefined) {
    headers.set("x-tenant-id", options.tenantId);
  }
  if (method === "POST") {
    headers.set("content-type", "application/json");
    return new Request(url, {
      method,
      headers,
      body: JSON.stringify(options.body ?? {}),
    });
  }
  return new Request(url, { method, headers });
}

describe("api/v2/fmgmake/continuous-pmf-sean-ellis-tracker route", () => {
  beforeEach(() => {
    defaultPmfTrackerStore.reset();
  });

  test("returns 401 when x-tenant-id header is missing", async () => {
    const getRes = await GET(makeRequest("GET"));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      makeRequest("POST", {
        body: { action: "create_campaign", name: "No Tenant" },
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("creates a campaign, records responses, and returns 40% benchmark cohort report", async () => {
    const createRes = await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: {
          action: "create_campaign",
          name: "Q1 Continuous PMF",
          samplingRate: 0.4,
        },
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      campaign: { id: string; name: string };
    };
    const campaignId = created.campaign.id;

    const submissions = [
      {
        userId: "u1",
        choice: "very_disappointed",
        cohort: "pro",
        segment: "designer",
        primaryBenefit: "Speed",
      },
      {
        userId: "u2",
        choice: "very_disappointed",
        cohort: "pro",
        segment: "designer",
        primaryBenefit: "Speed",
      },
      {
        userId: "u3",
        choice: "somewhat_disappointed",
        cohort: "starter",
        segment: "analyst",
        improvementSuggestion: "CSV export",
      },
      {
        userId: "u4",
        choice: "not_disappointed",
        cohort: "starter",
        segment: "analyst",
      },
      {
        userId: "u5",
        choice: "no_longer_use",
        cohort: "starter",
        segment: "analyst",
      },
    ];

    for (const item of submissions) {
      const res = await POST(
        makeRequest("POST", {
          tenantId: "tenant-alpha",
          body: {
            action: "record_response",
            campaignId,
            ...item,
            submittedAt: "2026-04-10T12:00:00.000Z",
          },
        })
      );
      expect(res.status).toBe(201);
    }

    const reportRes = await GET(
      makeRequest("GET", {
        tenantId: "tenant-alpha",
        query: `campaignId=${encodeURIComponent(campaignId)}`,
      })
    );
    expect(reportRes.status).toBe(200);
    const data = (await reportRes.json()) as {
      report: {
        overall: {
          pmfScorePct: number;
          rawPmfScorePct: number;
          status: string;
          meetsBenchmark: boolean;
        };
        hxcSummary: {
          hxcCount: number;
          topBenefits: Array<{ label: string; count: number }>;
        };
      };
    };

    expect(data.report.overall.pmfScorePct).toBe(50);
    expect(data.report.overall.rawPmfScorePct).toBe(40);
    expect(data.report.overall.status).toBe("achieved");
    expect(data.report.overall.meetsBenchmark).toBe(true);
    expect(data.report.hxcSummary.hxcCount).toBe(2);
    expect(data.report.hxcSummary.topBenefits[0]?.label).toBe("Speed");
  });

  test("enforces 403 on cross-tenant report, response, and sampling access", async () => {
    const createRes = await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: { action: "create_campaign", name: "Private Campaign" },
      })
    );
    const created = (await createRes.json()) as { campaign: { id: string } };
    const campaignId = created.campaign.id;

    const crossReport = await GET(
      makeRequest("GET", {
        tenantId: "tenant-beta",
        query: `campaignId=${encodeURIComponent(campaignId)}`,
      })
    );
    expect(crossReport.status).toBe(403);

    const crossRecord = await POST(
      makeRequest("POST", {
        tenantId: "tenant-beta",
        body: {
          action: "record_response",
          campaignId,
          userId: "intruder",
          choice: "very_disappointed",
        },
      })
    );
    expect(crossRecord.status).toBe(403);

    const crossSample = await POST(
      makeRequest("POST", {
        tenantId: "tenant-beta",
        body: {
          action: "evaluate_sampling",
          campaignId,
          userId: "intruder",
        },
      })
    );
    expect(crossSample.status).toBe(403);
  });

  test("evaluates deterministic sampling via both POST and GET action=sample", async () => {
    const createRes = await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: {
          action: "create_campaign",
          name: "Deterministic Sample",
          samplingRate: 0.5,
        },
      })
    );
    const created = (await createRes.json()) as { campaign: { id: string } };
    const campaignId = created.campaign.id;

    const postSample = await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: {
          action: "evaluate_sampling",
          campaignId,
          userId: "user-99",
          accountAgeDays: 30,
          sessionCount: 5,
        },
      })
    );
    expect(postSample.status).toBe(200);
    const postPayload = (await postSample.json()) as {
      sampling: { hashHex: string; selected: boolean; eligible: boolean };
    };

    const getSample = await GET(
      makeRequest("GET", {
        tenantId: "tenant-alpha",
        query: `campaignId=${encodeURIComponent(campaignId)}&action=sample&userId=user-99&accountAgeDays=30&sessionCount=5`,
      })
    );
    expect(getSample.status).toBe(200);
    const getPayload = (await getSample.json()) as {
      sampling: { hashHex: string; selected: boolean; eligible: boolean };
    };

    expect(getPayload.sampling.eligible).toBe(true);
    expect(getPayload.sampling.hashHex).toBe(postPayload.sampling.hashHex);
    expect(getPayload.sampling.selected).toBe(postPayload.sampling.selected);
  });

  test("lists tenant campaigns and rejects unsupported actions or invalid choices with 400", async () => {
    await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: { action: "create_campaign", name: "Listed Campaign" },
      })
    );

    const listRes = await GET(makeRequest("GET", { tenantId: "tenant-alpha" }));
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as {
      campaigns: Array<{ name: string }>;
    };
    expect(listData.campaigns).toHaveLength(1);
    expect(listData.campaigns[0]?.name).toBe("Listed Campaign");

    const badActionRes = await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: { action: "unknown_action" },
      })
    );
    expect(badActionRes.status).toBe(400);

    const badChoiceRes = await POST(
      makeRequest("POST", {
        tenantId: "tenant-alpha",
        body: {
          action: "record_response",
          campaignId: "pmfc_any",
          userId: "u1",
          choice: "mildly_happy",
        },
      })
    );
    expect(badChoiceRes.status).toBe(400);
  });
});
