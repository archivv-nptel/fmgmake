import { describe, expect, test } from "vitest";
import {
  AnomalyForbiddenError,
  AnomalySentimentSpikeService,
  AnomalyValidationError,
  DEFAULT_CRITICAL_Z_THRESHOLD,
  DEFAULT_MIN_SAMPLE_SIZE,
  DEFAULT_WARNING_Z_THRESHOLD,
  fnv1aHex,
} from "./service";

describe("AnomalySentimentSpikeService", () => {
  test("configures monitor with default low-volume guard and Z-score thresholds", () => {
    const service = new AnomalySentimentSpikeService();
    const monitor = service.configureMonitor("tenant-a", {
      monitorId: "csat-checkout",
      name: "Checkout CSAT",
      metricType: "csat",
      channel: "web",
    });

    expect(monitor.monitorId).toBe("csat-checkout");
    expect(monitor.tenantId).toBe("tenant-a");
    expect(monitor.minSampleSize).toBe(DEFAULT_MIN_SAMPLE_SIZE);
    expect(monitor.warningZThreshold).toBe(DEFAULT_WARNING_Z_THRESHOLD);
    expect(monitor.criticalZThreshold).toBe(DEFAULT_CRITICAL_Z_THRESHOLD);
  });

  test("rejects invalid minSampleSize below 1 or inverted Z thresholds", () => {
    const service = new AnomalySentimentSpikeService();

    expect(() =>
      service.configureMonitor("tenant-a", {
        name: "Invalid Volume",
        metricType: "nps",
        minSampleSize: 0,
      })
    ).toThrow(AnomalyValidationError);

    expect(() =>
      service.configureMonitor("tenant-a", {
        name: "Invalid Thresholds",
        metricType: "sentiment",
        warningZThreshold: 3.5,
        criticalZThreshold: 2.5,
      })
    ).toThrow(AnomalyValidationError);
  });

  test("suppresses alert with insufficient_volume when sample count is below minSampleSize", () => {
    const service = new AnomalySentimentSpikeService();
    const monitor = service.configureMonitor("tenant-a", {
      monitorId: "nps-mobile",
      name: "Mobile NPS",
      metricType: "nps",
    });

    const result = service.evaluateWindow("tenant-a", {
      monitorId: monitor.monitorId,
      windowStart: "2026-12-18T10:00:00Z",
      windowEnd: "2026-12-18T11:00:00Z",
      currentMean: -40,
      currentSampleCount: 29,
      baselineMean: 55,
      baselineStdDev: 5,
    });

    expect(result.status).toBe("insufficient_volume");
    expect(result.severity).toBe("normal");
    expect(result.direction).toBe("stable");
    expect(result.zScore).toBeNull();
    expect(result.alert).toBeNull();
    expect(result.rootCausePrompt).toBeNull();
    expect(result.suppressedReason).toContain("29");
    expect(service.listAlerts("tenant-a")).toHaveLength(0);
  });

  test("returns normal and stable when rolling Z-score is within threshold", () => {
    const service = new AnomalySentimentSpikeService();
    const monitor = service.configureMonitor("tenant-a", {
      monitorId: "csat-support",
      name: "Support CSAT",
      metricType: "csat",
    });

    const result = service.evaluateWindow("tenant-a", {
      monitorId: monitor.monitorId,
      windowStart: "2026-12-18T11:00:00Z",
      windowEnd: "2026-12-18T12:00:00Z",
      currentMean: 4.35,
      currentSampleCount: 45,
      baselineMean: 4.5,
      baselineStdDev: 0.2,
    });

    expect(result.status).toBe("evaluated");
    expect(result.severity).toBe("normal");
    expect(result.direction).toBe("stable");
    expect(result.zScore).toBe(-0.75);
    expect(result.alert).toBeNull();
    expect(result.rootCausePrompt).toBeNull();
  });

  test("triggers warning drop alert with R03 channel and R38 root-cause prompt", () => {
    const service = new AnomalySentimentSpikeService();
    const monitor = service.configureMonitor("tenant-a", {
      monitorId: "csat-billing",
      name: "Billing CSAT",
      metricType: "csat",
    });

    const result = service.evaluateWindow("tenant-a", {
      monitorId: monitor.monitorId,
      windowStart: "2026-12-18T12:00:00Z",
      windowEnd: "2026-12-18T13:00:00Z",
      currentMean: 3.75,
      currentSampleCount: 52,
      baselineMean: 4.25,
      baselineStdDev: 0.2,
      sampleComments: ["Invoice PDF failed to download", "Card declined twice"],
    });

    expect(result.status).toBe("evaluated");
    expect(result.severity).toBe("warning");
    expect(result.direction).toBe("drop");
    expect(result.zScore).toBe(-2.5);
    expect(result.alert?.channels).toEqual(["r03_in_app"]);
    expect(result.alert?.eventType).toBe("anomaly_sentiment_spike");
    expect(result.rootCausePrompt?.targetWorkflow).toBe("r38_root_cause_summary");
    expect(result.rootCausePrompt?.userPrompt).toContain("Invoice PDF failed to download");
    expect(service.listAlerts("tenant-a")).toHaveLength(1);
  });

  test("triggers critical spike alert from baselineValues and escalates to R03 and R21", () => {
    const service = new AnomalySentimentSpikeService();
    const monitor = service.configureMonitor("tenant-a", {
      monitorId: "sentiment-social",
      name: "Social Negative Sentiment Index",
      metricType: "sentiment",
      minSampleSize: 20,
    });

    const baselineValues = Array.from({ length: 10 }, (_, index) => (index % 2 === 0 ? 0.2 : 0.24));

    const result = service.evaluateWindow("tenant-a", {
      monitorId: monitor.monitorId,
      windowStart: "2026-12-18T13:00:00Z",
      windowEnd: "2026-12-18T14:00:00Z",
      currentMean: 0.35,
      currentSampleCount: 40,
      baselineValues,
      evaluatedAt: "2026-12-18T14:01:00Z",
    });

    expect(result.status).toBe("evaluated");
    expect(result.severity).toBe("critical");
    expect(result.direction).toBe("spike");
    expect(result.baselineMean).toBe(0.22);
    expect(result.baselineStdDev).toBe(0.02);
    expect(result.zScore).toBe(6.5);
    expect(result.alert?.channels).toEqual(["r03_in_app", "r21_webhook_slack"]);
    expect(result.alert?.fingerprint).toBe(
      fnv1aHex("tenant-a|sentiment-social|sentiment|spike|2026-12-18T13:00:00Z|2026-12-18T14:00:00Z")
    );
  });

  test("enforces strict tenant isolation across configure, evaluate, and list operations", () => {
    const service = new AnomalySentimentSpikeService();
    service.configureMonitor("tenant-a", {
      monitorId: "shared-id",
      name: "Tenant A Monitor",
      metricType: "csat",
    });
    service.configureMonitor("tenant-b", {
      monitorId: "tenant-b-mon",
      name: "Tenant B Monitor",
      metricType: "nps",
    });

    expect(() =>
      service.configureMonitor("tenant-b", {
        monitorId: "shared-id",
        name: "Hijack Attempt",
        metricType: "csat",
      })
    ).toThrow(AnomalyForbiddenError);

    expect(() =>
      service.evaluateWindow("tenant-b", {
        monitorId: "shared-id",
        windowStart: "2026-12-18T14:00:00Z",
        windowEnd: "2026-12-18T15:00:00Z",
        currentMean: 2.0,
        currentSampleCount: 50,
        baselineMean: 4.5,
        baselineStdDev: 0.5,
      })
    ).toThrow(AnomalyForbiddenError);

    expect(() => service.listAlerts("tenant-b", { monitorId: "shared-id" })).toThrow(AnomalyForbiddenError);

    expect(service.listMonitors("tenant-a")).toHaveLength(1);
    expect(service.listMonitors("tenant-b")).toHaveLength(1);
  });
});
