import { describe, expect, test } from "vitest";
import {
  InMemoryR07OtelCollectorTransport,
  R07TelemetryOtelAdapter,
  computeDeterministicHeadHashFraction,
  evaluateAdaptiveSampling,
} from "../../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_adapter";
import {
  SLO_WINDOW_TABLE,
  telemetryIngestPayloadSchema,
} from "../../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_schema";

function makeSpanPayload(overrides: {
  tenantId?: string;
  traceId: string;
  status?: "ok" | "error" | "unset";
  durationMs?: number;
  serviceName?: string;
  headSampleRate?: number;
  highLatencyThresholdMs?: number;
  instrumentationCpuOverheadPercent?: number;
}) {
  return telemetryIngestPayloadSchema.parse({
    tenantId: overrides.tenantId ?? "tenant-alpha",
    kind: "span",
    traceId: overrides.traceId,
    span: {
      traceId: overrides.traceId,
      spanId: "span-001",
      operationName: "POST /api/v2/run",
      serviceName: overrides.serviceName ?? "fmgmake-web",
      status: overrides.status ?? "ok",
      durationMs: overrides.durationMs ?? 80,
      startedAt: new Date().toISOString(),
    },
    samplingPolicy: {
      headSampleRate: overrides.headSampleRate ?? 0.1,
      highLatencyThresholdMs: overrides.highLatencyThresholdMs ?? 1000,
    },
    instrumentationCpuOverheadPercent: overrides.instrumentationCpuOverheadPercent,
  });
}

describe("R07TelemetryOtelAdapter — adaptive sampling, CPU < 1.5% SLA, SLO windows & [SES-2] fallback", () => {
  test("preserves 100% of error traces, high-latency traces, and cost anomalies even when headSampleRate=0", () => {
    // 1. Error span (status === "error")
    const errorSpan = makeSpanPayload({
      traceId: "trace-err-span-01",
      status: "error",
      durationMs: 25,
      headSampleRate: 0,
    });
    const errorSpanDecision = evaluateAdaptiveSampling(errorSpan, false);
    expect(errorSpanDecision.sampled).toBe(true);
    expect(errorSpanDecision.reason).toBe("error_trace_preserved");
    expect(errorSpanDecision.tailOverride).toBe(true);

    // 2. Explicit error event
    const errorEvent = telemetryIngestPayloadSchema.parse({
      tenantId: "tenant-alpha",
      kind: "error",
      traceId: "trace-err-evt-01",
      errorEvent: {
        errorCode: "E_UPSTREAM",
        errorType: "UpstreamError",
        message: "Upstream gateway failed",
      },
      samplingPolicy: { headSampleRate: 0 },
    });
    const errorEventDecision = evaluateAdaptiveSampling(errorEvent, false);
    expect(errorEventDecision.sampled).toBe(true);
    expect(errorEventDecision.reason).toBe("error_trace_preserved");

    // 3. High-latency trace (>= threshold)
    const slowSpan = makeSpanPayload({
      traceId: "trace-slow-01",
      status: "ok",
      durationMs: 1250,
      headSampleRate: 0,
      highLatencyThresholdMs: 1000,
    });
    const slowDecision = evaluateAdaptiveSampling(slowSpan, false);
    expect(slowDecision.sampled).toBe(true);
    expect(slowDecision.reason).toBe("high_latency_preserved");
    expect(slowDecision.tailOverride).toBe(true);

    // 4. Cost anomaly via explicit flag
    const flaggedCost = telemetryIngestPayloadSchema.parse({
      tenantId: "tenant-alpha",
      kind: "usage_metering",
      traceId: "trace-cost-flag-01",
      usageMeter: {
        meterName: "ai_inference",
        unit: "tokens",
        quantity: 100000,
        estimatedCostUsd: 1.2,
        costAnomalyFlag: true,
      },
      samplingPolicy: { headSampleRate: 0 },
    });
    const flaggedCostDecision = evaluateAdaptiveSampling(flaggedCost, false);
    expect(flaggedCostDecision.sampled).toBe(true);
    expect(flaggedCostDecision.reason).toBe("cost_anomaly_preserved");

    // 5. Cost anomaly via threshold (>= costAnomalyThresholdUsd)
    const thresholdCost = telemetryIngestPayloadSchema.parse({
      tenantId: "tenant-alpha",
      kind: "usage_metering",
      traceId: "trace-cost-thresh-01",
      usageMeter: {
        meterName: "ai_inference",
        unit: "usd",
        quantity: 1,
        estimatedCostUsd: 12.5,
      },
      samplingPolicy: { headSampleRate: 0, costAnomalyThresholdUsd: 5 },
    });
    const thresholdCostDecision = evaluateAdaptiveSampling(thresholdCost, false);
    expect(thresholdCostDecision.sampled).toBe(true);
    expect(thresholdCostDecision.reason).toBe("cost_anomaly_preserved");
  });

  test("applies deterministic head-based sampling for normal healthy traces", () => {
    const traceId = "trace-healthy-deterministic-001";
    const fracA = computeDeterministicHeadHashFraction(traceId);
    const fracB = computeDeterministicHeadHashFraction(traceId);
    expect(fracA).toBe(fracB);
    expect(fracA).toBeGreaterThanOrEqual(0);
    expect(fracA).toBeLessThan(1);

    const alwaysKeep = makeSpanPayload({ traceId, headSampleRate: 1 });
    expect(evaluateAdaptiveSampling(alwaysKeep, false).reason).toBe("head_sampled");

    const alwaysDrop = makeSpanPayload({ traceId, headSampleRate: 0 });
    expect(evaluateAdaptiveSampling(alwaysDrop, false).reason).toBe("head_dropped");
  });

  test("enforces < 1.5% CPU instrumentation overhead SLA guard by shedding healthy traces while preserving tail anomalies", async () => {
    const adapter = new R07TelemetryOtelAdapter({ initialCpuOverheadPercent: 0.5 });

    // Within budget (< 1.5%): healthy trace with headSampleRate=1 is sampled
    const underBudget = await adapter.ingest(
      makeSpanPayload({
        traceId: "trace-cpu-ok-01",
        headSampleRate: 1,
        instrumentationCpuOverheadPercent: 1.49,
      })
    );
    expect(underBudget.cpuOverhead.withinBudget).toBe(true);
    expect(underBudget.cpuOverhead.circuitBreakerOpen).toBe(false);
    expect(underBudget.sampling.sampled).toBe(true);
    expect(underBudget.sampling.reason).toBe("head_sampled");

    // At/above budget (>= 1.5%): circuit breaker opens and sheds healthy trace
    const overBudgetHealthy = await adapter.ingest(
      makeSpanPayload({
        traceId: "trace-cpu-shed-01",
        headSampleRate: 1,
        instrumentationCpuOverheadPercent: 1.5,
      })
    );
    expect(overBudgetHealthy.cpuOverhead.withinBudget).toBe(false);
    expect(overBudgetHealthy.cpuOverhead.circuitBreakerOpen).toBe(true);
    expect(overBudgetHealthy.sampling.sampled).toBe(false);
    expect(overBudgetHealthy.sampling.reason).toBe("cpu_budget_shed");

    // Even while circuit breaker is open, error traces are STILL 100% preserved
    const overBudgetError = await adapter.ingest(
      makeSpanPayload({
        traceId: "trace-cpu-err-01",
        status: "error",
        headSampleRate: 1,
      })
    );
    expect(overBudgetError.sampling.sampled).toBe(true);
    expect(overBudgetError.sampling.reason).toBe("error_trace_preserved");
  });

  test("aggregates fmgmake_telemetry_slo_windows_f11 metrics with tenant isolation and latency percentiles", async () => {
    const adapter = new R07TelemetryOtelAdapter();

    const durations = [20, 40, 60, 80, 100, 200, 400, 600, 1200, 2000];
    for (let i = 0; i < durations.length; i += 1) {
      await adapter.ingest(
        makeSpanPayload({
          tenantId: "tenant-alpha",
          traceId: `trace-slo-${String(i).padStart(4, "0")}`,
          status: i === 9 ? "error" : "ok",
          durationMs: durations[i],
          serviceName: "workflow-runner",
          headSampleRate: 1,
        })
      );
    }

    // Usage metering for tenant-alpha
    await adapter.ingest(
      telemetryIngestPayloadSchema.parse({
        tenantId: "tenant-alpha",
        kind: "usage_metering",
        traceId: "trace-meter-0001",
        usageMeter: {
          meterName: "api_calls",
          unit: "requests",
          quantity: 150,
          estimatedCostUsd: 6.25,
        },
      })
    );

    // Noise from tenant-beta must never leak into tenant-alpha's SLO window
    await adapter.ingest(
      makeSpanPayload({
        tenantId: "tenant-beta",
        traceId: "trace-beta-0001",
        status: "error",
        durationMs: 9999,
        headSampleRate: 1,
      })
    );

    const slo = await adapter.querySloWindow({
      tenantId: "tenant-alpha",
      windowMinutes: 60,
      includeHealth: true,
    });

    expect(slo.table).toBe(SLO_WINDOW_TABLE);
    expect(slo.tenantId).toBe("tenant-alpha");
    expect(slo.totalEvents).toBe(11);
    expect(slo.errorCount).toBe(1);
    expect(slo.highLatencyCount).toBe(1); // 1200ms (2000ms was classified as error_trace_preserved first)
    expect(slo.costAnomalyCount).toBe(1);
    expect(slo.latencyMs.p50).toBe(100);
    expect(slo.latencyMs.p95).toBe(2000);
    expect(slo.latencyMs.p99).toBe(2000);
    expect(slo.usageTotals.totalQuantity).toBe(150);
    expect(slo.usageTotals.totalEstimatedCostUsd).toBe(6.25);
    expect(slo.usageTotals.byMeter.api_calls).toBe(150);
    expect(slo.collectorStatus).toBe("healthy");

    // Service filter narrows to workflow-runner spans only
    const filtered = await adapter.querySloWindow({
      tenantId: "tenant-alpha",
      windowMinutes: 60,
      serviceName: "workflow-runner",
      includeHealth: false,
    });
    expect(filtered.totalEvents).toBe(10);
  });

  test("[SES-2] gracefully falls back to bounded local buffer when R07 OTel collector is unavailable and flushes on recovery", async () => {
    const transport = new InMemoryR07OtelCollectorTransport();
    const adapter = new R07TelemetryOtelAdapter({ transport, maxFallbackBufferSize: 2 });

    adapter.setCollectorAvailable(false);

    const r1 = await adapter.ingest(
      makeSpanPayload({ traceId: "trace-fb-0001", status: "error", headSampleRate: 1 })
    );
    const r2 = await adapter.ingest(
      makeSpanPayload({ traceId: "trace-fb-0002", status: "error", headSampleRate: 1 })
    );
    const r3 = await adapter.ingest(
      makeSpanPayload({ traceId: "trace-fb-0003", status: "error", headSampleRate: 1 })
    );

    expect(r1.collectorStatus).toBe("degraded_fallback");
    expect(r1.fallbackBuffered).toBe(true);
    expect(r2.fallbackBuffered).toBe(true);
    expect(r3.fallbackBuffered).toBe(true);
    // Bounded buffer evicts oldest when full (maxFallbackBufferSize=2)
    expect(adapter.getFallbackBufferSize("tenant-alpha")).toBe(2);

    // Flush while still unavailable leaves items buffered
    const failedFlush = await adapter.flushFallbackBuffer();
    expect(failedFlush.flushed).toBe(0);
    expect(failedFlush.remaining).toBe(2);

    // Recover collector and flush buffered traces
    adapter.setCollectorAvailable(true);
    const recoveredFlush = await adapter.flushFallbackBuffer();
    expect(recoveredFlush.flushed).toBe(2);
    expect(recoveredFlush.remaining).toBe(0);
    expect(transport.getExportedRecords("tenant-alpha")).toHaveLength(2);
  });
});
