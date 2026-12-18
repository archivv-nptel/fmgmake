import { beforeEach, describe, expect, test } from "vitest";
import { resetOmnichannelVocIngestStore } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.local/api/v2/fmgmake/omnichannel-unify-feedback-ingest";

describe("Omnichannel Unify-Feedback Ingest Route (R22-F58)", () => {
  beforeEach(() => {
    resetOmnichannelVocIngestStore();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = GET(new Request(BASE_URL));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [] }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant query or payload access", async () => {
    const getRes = GET(
      new Request(`${BASE_URL}?tenantId=tenant-other`, {
        headers: { "x-tenant-id": "tenant-alpha" },
      })
    );
    expect(getRes.status).toBe(403);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify({
          tenantId: "tenant-other",
          items: [
            {
              source: "email",
              payload: { id: "em-1", body: "Cross tenant attempt" },
            },
          ],
        }),
      })
    );
    expect(postRes.status).toBe(403);
  });

  test("POST ingests multi-channel batch with schema drift and R38/R24 enrichment", async () => {
    const res = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify({
          items: [
            {
              source: "app_store",
              connectorId: "ios-sync",
              payload: {
                review_id: "ios-101",
                comment: "Crash on billing screen after update",
                stars: 1,
                created_at: "2026-12-18T08:00:00.000Z",
                iosBuild: "2026.12.1",
              },
            },
            {
              source: "trustpilot",
              payload: {
                id: "tp-202",
                text: "Great support and smooth onboarding",
                rating: 5,
                created_at: "2026-12-18T09:00:00.000Z",
              },
            },
          ],
        }),
      })
    );

    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      ingestedCount: number;
      schemaDriftCount: number;
      records: Array<{
        source: string;
        schemaDriftDetected: boolean;
        unmappedAttributes: Record<string, unknown>;
        enrichment: { r24UrgencyTier: string; r38ThemeHints: string[] };
      }>;
      auditEntries: Array<{ outcome: string }>;
      channelSummary: Array<{ source: string; totalRecords: number }>;
    };

    expect(data.ingestedCount).toBe(2);
    expect(data.schemaDriftCount).toBe(1);
    expect(data.auditEntries).toHaveLength(2);
    expect(data.channelSummary).toHaveLength(2);

    const iosRecord = data.records.find((r) => r.source === "app_store");
    expect(iosRecord?.schemaDriftDetected).toBe(true);
    expect(iosRecord?.unmappedAttributes).toEqual({ iosBuild: "2026.12.1" });
    expect(iosRecord?.enrichment.r38ThemeHints).toContain("billing");
    expect(iosRecord?.enrichment.r38ThemeHints).toContain("reliability");
  });

  test("POST handles duplicate connector replay idempotently with status 200", async () => {
    const body = JSON.stringify({
      source: "chatwoot_r21",
      payload: {
        conversation_id: "cw-777",
        message: "Need help with SSO setup",
        created_at: "2026-12-18T10:15:00.000Z",
      },
    });

    const firstRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body,
      })
    );
    expect(firstRes.status).toBe(201);

    const replayRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body,
      })
    );
    expect(replayRes.status).toBe(200);

    const replayData = (await replayRes.json()) as {
      ingestedCount: number;
      deduplicatedCount: number;
    };
    expect(replayData.ingestedCount).toBe(0);
    expect(replayData.deduplicatedCount).toBe(1);
  });

  test("GET returns tenant-isolated records, audit log, and supports source/drift filters", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify({
          items: [
            {
              source: "zendesk",
              payload: {
                ticket_id: "zd-1",
                description: "Slow dashboard performance",
                extraField: "drift-val",
                created_at: "2026-12-18T11:00:00.000Z",
              },
            },
            {
              source: "email",
              payload: {
                id: "em-2",
                body: "Thanks for the fast reply",
                created_at: "2026-12-18T11:10:00.000Z",
              },
            },
          ],
        }),
      })
    );

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-beta",
        },
        body: JSON.stringify({
          source: "zendesk",
          payload: {
            ticket_id: "zd-beta",
            description: "Beta tenant private feedback",
            extraField: "beta-drift",
          },
        }),
      })
    );

    const filteredRes = GET(
      new Request(`${BASE_URL}?source=zendesk&onlySchemaDrift=true`, {
        headers: { "x-tenant-id": "tenant-alpha" },
      })
    );
    expect(filteredRes.status).toBe(200);

    const payload = (await filteredRes.json()) as {
      tenantId: string;
      totalRecords: number;
      records: Array<{ tenantId: string; externalId: string }>;
      auditLog: Array<{ source: string }>;
    };
    expect(payload.tenantId).toBe("tenant-alpha");
    expect(payload.totalRecords).toBe(1);
    expect(payload.records[0]?.externalId).toBe("zd-1");
    expect(payload.records.every((r) => r.tenantId === "tenant-alpha")).toBe(true);
    expect(payload.auditLog).toHaveLength(1);
  });

  test("returns 400 for unsupported channels or malformed JSON", async () => {
    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: "{not-valid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badChannelRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify({
          source: "unknown_channel",
          payload: { body: "hello" },
        }),
      })
    );
    expect(badChannelRes.status).toBe(400);
  });
});
