import { describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  FEATURE_ID,
  RealTimeSentimentClusteringService,
  fnv1aHex,
} from "./index";

describe("RealTimeSentimentClusteringService (R22-F04)", () => {
  test("scores positive and negative responses and extracts normalized themes", () => {
    const service = new RealTimeSentimentClusteringService();

    const positive = service.analyzeResponse({
      tenantId: "tenant-alpha",
      responseId: "resp-1",
      surveyId: "srv-1",
      text: "Onboarding walkthrough was intuitive and support was helpful.",
    });

    expect(positive.featureId).toBe(FEATURE_ID);
    expect(positive.contractTier).toBe(CONTRACT_TIER);
    expect(positive.event.type).toBe(CLOUD_EVENT_TYPE);
    expect(positive.result.polarity).toBe("positive");
    expect(positive.result.score).toBeGreaterThan(0.5);
    expect(positive.result.themes).toEqual(["onboarding", "support", "ux"]);

    const negative = service.analyzeResponse({
      tenantId: "tenant-alpha",
      responseId: "resp-2",
      surveyId: "srv-1",
      text: "Pricing is overpriced and performance is very slow.",
    });

    expect(negative.result.polarity).toBe("negative");
    expect(negative.result.score).toBeLessThan(-0.5);
    expect(negative.result.themes).toEqual(["performance", "pricing"]);
  });

  test("maintains tenant-scoped theme clusters with volume, average sentiment, and FNV-1a digest", () => {
    const service = new RealTimeSentimentClusteringService();

    service.analyzeResponse({
      tenantId: "tenant-alpha",
      responseId: "resp-10",
      surveyId: "srv-2",
      text: "Pricing plan is affordable and great.",
    });
    service.analyzeResponse({
      tenantId: "tenant-alpha",
      responseId: "resp-11",
      surveyId: "srv-2",
      text: "Pricing is expensive and poor.",
    });

    const overview = service.getOverview("tenant-alpha");
    expect(overview.totalResponses).toBe(2);
    expect(overview.clusters).toHaveLength(1);

    const pricingCluster = overview.clusters[0];
    expect(pricingCluster.theme).toBe("pricing");
    expect(pricingCluster.volume).toBe(2);
    expect(pricingCluster.averageSentiment).toBe(0);
    expect(pricingCluster.polarity).toBe("neutral");
    expect(pricingCluster.digest).toBe(fnv1aHex("tenant-alpha|pricing|2|0.0000"));
  });

  test("deduplicates repeated analyzeResponse calls using Idempotency-Key", () => {
    const service = new RealTimeSentimentClusteringService();

    const first = service.analyzeResponse({
      tenantId: "tenant-beta",
      responseId: "resp-20",
      surveyId: "srv-3",
      text: "Support ticket response was fast and helpful.",
      idempotencyKey: "idem-20",
    });

    const replay = service.analyzeResponse({
      tenantId: "tenant-beta",
      responseId: "resp-20",
      surveyId: "srv-3",
      text: "Support ticket response was fast and helpful.",
      idempotencyKey: "idem-20",
    });

    expect(first.idempotentReplay).toBe(false);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.result.responseId).toBe(first.result.responseId);

    const overview = service.getOverview("tenant-beta");
    expect(overview.totalResponses).toBe(1);
  });

  test("tracks P95 inference SLA compliance under 950ms and flags breaches", () => {
    const service = new RealTimeSentimentClusteringService();

    service.analyzeResponse({
      tenantId: "tenant-sla",
      responseId: "resp-30",
      surveyId: "srv-4",
      text: "UX interface is clean and intuitive.",
      observedLatencyMs: 120,
    });
    service.analyzeResponse({
      tenantId: "tenant-sla",
      responseId: "resp-31",
      surveyId: "srv-4",
      text: "Performance is fast.",
      observedLatencyMs: 240,
    });

    const compliantOverview = service.getOverview("tenant-sla");
    expect(compliantOverview.sla.slaCompliant).toBe(true);
    expect(compliantOverview.sla.p95LatencyMs).toBeLessThan(950);

    service.analyzeResponse({
      tenantId: "tenant-sla",
      responseId: "resp-32",
      surveyId: "srv-4",
      text: "Performance is slow.",
      observedLatencyMs: 1120,
    });

    const breachedOverview = service.getOverview("tenant-sla");
    expect(breachedOverview.sla.slaCompliant).toBe(false);
    expect(breachedOverview.sla.p95LatencyMs).toBe(1120);
  });

  test("switches to SES-2 degraded fallback mode using lexicon-only scorer without R38 enrichment", () => {
    const service = new RealTimeSentimentClusteringService();

    const enriched = service.analyzeResponse({
      tenantId: "tenant-ses2",
      responseId: "resp-40",
      surveyId: "srv-5",
      text: "The onboarding setup was not great.",
    });

    expect(enriched.result.enrichmentMode).toBe("r38_enriched");
    expect(enriched.result.degradedMode).toBe(false);
    expect(enriched.result.polarity).toBe("negative");

    const modeChange = service.setDegradedMode("tenant-ses2", true, "idem-deg");
    expect(modeChange.degradedMode).toBe(true);
    expect(modeChange.enrichmentMode).toBe("lexicon_fallback");
    expect(modeChange.idempotentReplay).toBe(false);

    const fallback = service.analyzeResponse({
      tenantId: "tenant-ses2",
      responseId: "resp-41",
      surveyId: "srv-5",
      text: "The onboarding setup was not great.",
    });

    expect(fallback.result.enrichmentMode).toBe("lexicon_fallback");
    expect(fallback.result.degradedMode).toBe(true);
    expect(fallback.result.polarity).toBe("positive");
  });

  test("isolates tenants and supports recomputeClusters and deleteCluster", () => {
    const service = new RealTimeSentimentClusteringService();

    const analyzed = service.analyzeResponse({
      tenantId: "tenant-one",
      responseId: "resp-50",
      surveyId: "srv-6",
      text: "Great support and smooth UX.",
    });
    service.analyzeResponse({
      tenantId: "tenant-two",
      responseId: "resp-51",
      surveyId: "srv-6",
      text: "Pricing is expensive.",
    });

    const clusterToDelete = analyzed.updatedClusters[0];
    expect(service.hasClusterInOtherTenant("tenant-two", clusterToDelete.clusterId)).toBe(true);

    const deleted = service.deleteCluster("tenant-one", clusterToDelete.clusterId);
    expect(deleted.deleted).toBe(true);
    expect(service.getOverview("tenant-one").clusters).toHaveLength(1);

    const recomputed = service.recomputeClusters("tenant-one", "idem-rec");
    expect(recomputed.recomputedCount).toBe(2);
    expect(recomputed.clusters).toHaveLength(2);
    expect(service.getOverview("tenant-two").clusters).toHaveLength(1);
  });
});
