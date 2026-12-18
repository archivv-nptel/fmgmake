import { describe, expect, test } from "vitest";
import { VOC_CHANNELS, createOmnichannelVocIngestService, fnv1aHex } from "./index";
import type { RawFeedbackEnvelope } from "./index";

describe("OmnichannelVocIngestService (R22-F58)", () => {
  test("normalizes all 10 external VoC channels into canonical records", () => {
    const service = createOmnichannelVocIngestService();
    const items: RawFeedbackEnvelope[] = VOC_CHANNELS.map((source, idx) => ({
      source,
      connectorId: `conn_${source}`,
      receivedAt: "2026-12-18T10:00:00.000Z",
      payload: {
        external_id: `${source}-ext-${idx + 1}`,
        title: `Feedback from ${source}`,
        body: `Great onboarding flow on ${source}`,
        rating: 4,
        authorName: `User ${idx + 1}`,
        created_at: `2026-12-18T09:${String(idx).padStart(2, "0")}:00.000Z`,
        tags: ["release-22", source],
      },
    }));

    const result = service.ingestBatch({
      tenantId: "tenant-alpha",
      items,
    });

    expect(VOC_CHANNELS).toHaveLength(10);
    expect(result.processedCount).toBe(10);
    expect(result.ingestedCount).toBe(10);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.schemaDriftCount).toBe(0);
    expect(result.channelSummary).toHaveLength(10);
    expect(result.records.every((r) => r.tenantId === "tenant-alpha")).toBe(true);
  });

  test("handles schema drift by capturing unknown attributes without failing ingest", () => {
    const service = createOmnichannelVocIngestService();
    const result = service.ingestBatch({
      tenantId: "tenant-drift",
      items: [
        {
          source: "play_store",
          payload: {
            review_id: "gp-901",
            comment: "App freezes during invoice checkout on Android 16",
            stars: 2,
            customer: {
              id: "cust-88",
              display_name: "Asha Rao",
              loyaltyTier: "gold",
            },
            submitted_at: "2026-12-17T12:30:00.000Z",
            deviceBuild: "Pixel-10-Beta",
            appVersionCode: 412,
          },
        },
      ],
    });

    expect(result.ingestedCount).toBe(1);
    expect(result.schemaDriftCount).toBe(1);

    const record = result.records[0];
    expect(record).toBeDefined();
    expect(record?.body).toContain("invoice checkout");
    expect(record?.rating).toBe(2);
    expect(record?.author.id).toBe("cust-88");
    expect(record?.author.name).toBe("Asha Rao");
    expect(record?.schemaDriftDetected).toBe(true);
    expect(record?.unmappedAttributes).toEqual({
      "customer.loyaltyTier": "gold",
      deviceBuild: "Pixel-10-Beta",
      appVersionCode: 412,
    });
    expect(record?.enrichment.schemaDriftFlag).toBe(true);
  });

  test("deduplicates duplicate connector replays idempotently via source + externalId", () => {
    const service = createOmnichannelVocIngestService();
    const envelope: RawFeedbackEnvelope = {
      source: "zendesk",
      connectorId: "zd-prod-1",
      receivedAt: "2026-12-18T11:00:00.000Z",
      payload: {
        ticket_id: "ZD-4421",
        subject: "Billing refund urgent",
        description: "Duplicate charge on monthly invoice, need refund urgently.",
        requester_email: "buyer@example.com",
        created_at: "2026-12-18T10:45:00.000Z",
      },
    };

    const first = service.ingestBatch({ tenantId: "tenant-a", items: [envelope] });
    const replay = service.ingestBatch({ tenantId: "tenant-a", items: [envelope] });

    expect(first.ingestedCount).toBe(1);
    expect(replay.ingestedCount).toBe(0);
    expect(replay.deduplicatedCount).toBe(1);
    expect(replay.records[0]?.id).toBe(first.records[0]?.id);
    expect(replay.records[0]?.dedupeFingerprint).toBe(first.records[0]?.dedupeFingerprint);

    const audit = service.getAuditLog("tenant-a", "zendesk");
    expect(audit).toHaveLength(2);
    expect(audit[0]?.outcome).toBe("ingested");
    expect(audit[1]?.outcome).toBe("deduplicated");
  });

  test("falls back to source + normalizedText + timestamp fingerprint when externalId is absent", () => {
    const service = createOmnichannelVocIngestService();
    const first = service.ingestBatch({
      tenantId: "tenant-slack",
      items: [
        {
          source: "slack",
          payload: {
            text: "  Search   latency is super slow today!  ",
            timestamp: "2026-12-18T08:00:00.000Z",
            slack_user: "@dev_ops",
          },
        },
      ],
    });

    const replay = service.ingestBatch({
      tenantId: "tenant-slack",
      items: [
        {
          source: "slack",
          payload: {
            message: "search latency is super slow today",
            created_at: "2026-12-18T08:00:00.000Z",
            slack_user: "@dev_ops",
          },
        },
      ],
    });

    expect(first.ingestedCount).toBe(1);
    expect(replay.ingestedCount).toBe(0);
    expect(replay.deduplicatedCount).toBe(1);
    expect(replay.records[0]?.dedupeFingerprint).toBe(first.records[0]?.dedupeFingerprint);
  });

  test("computes R38/R24 enrichment payload and channel summary statistics accurately", () => {
    const service = createOmnichannelVocIngestService();
    service.ingestBatch({
      tenantId: "tenant-stats",
      items: [
        {
          source: "g2",
          payload: {
            reviewId: "g2-1",
            body: "Critical outage and data loss after upgrade, terrible crash!",
            rating: 1,
            created_at: "2026-12-18T07:00:00.000Z",
          },
        },
        {
          source: "g2",
          payload: {
            reviewId: "g2-2",
            body: "Smooth setup and intuitive interface, love it.",
            rating: 5,
            created_at: "2026-12-18T09:00:00.000Z",
          },
        },
        {
          source: "in_app_survey",
          payload: {
            id: "nps-1",
            response: "Helpful support team",
            nps: 10,
            created_at: "2026-12-18T09:30:00.000Z",
          },
        },
      ],
    });

    const g2Records = service.listRecords({
      tenantId: "tenant-stats",
      source: "g2",
    });
    const criticalRecord = g2Records.find((r) => r.externalId === "g2-1");
    expect(criticalRecord?.enrichment.r24UrgencyTier).toBe("critical");
    expect(criticalRecord?.enrichment.sentimentHint).toBe("negative");
    expect(criticalRecord?.enrichment.r38ThemeHints).toContain("reliability");
    expect(criticalRecord?.enrichment.channelCategory).toBe("review_site");

    const summary = service.getChannelSummary("tenant-stats");
    const g2Summary = summary.find((s) => s.source === "g2");
    const surveySummary = summary.find((s) => s.source === "in_app_survey");

    expect(g2Summary?.totalRecords).toBe(2);
    expect(g2Summary?.averageRating).toBe(3);
    expect(g2Summary?.criticalCount).toBe(1);
    expect(surveySummary?.averageRating).toBe(5);
  });

  test("isolates records, audit logs, and summaries across tenants", () => {
    const service = createOmnichannelVocIngestService();
    service.ingestBatch({
      tenantId: "tenant-one",
      items: [
        {
          source: "intercom",
          payload: { id: "ic-1", body: "Tenant one ticket", created_at: "2026-12-18T10:00:00.000Z" },
        },
      ],
    });
    service.ingestBatch({
      tenantId: "tenant-two",
      items: [
        {
          source: "chatwoot_r21",
          payload: { id: "cw-1", body: "Tenant two chat", created_at: "2026-12-18T10:05:00.000Z" },
        },
      ],
    });

    const oneRecords = service.listRecords({ tenantId: "tenant-one" });
    const twoRecords = service.listRecords({ tenantId: "tenant-two" });

    expect(oneRecords).toHaveLength(1);
    expect(oneRecords[0]?.source).toBe("intercom");
    expect(twoRecords).toHaveLength(1);
    expect(twoRecords[0]?.source).toBe("chatwoot_r21");
    expect(service.getAuditLog("tenant-one")).toHaveLength(1);
    expect(service.getChannelSummary("tenant-two")).toHaveLength(1);
  });

  test("fnv1aHex is deterministic and collision-resistant across distinct inputs", () => {
    const hashA1 = fnv1aHex("app_store|rev-100");
    const hashA2 = fnv1aHex("app_store|rev-100");
    const hashB = fnv1aHex("play_store|rev-100");

    expect(hashA1).toBe(hashA2);
    expect(hashA1).toMatch(/^[0-9a-f]{16}$/);
    expect(hashA1).not.toBe(hashB);
  });
});
