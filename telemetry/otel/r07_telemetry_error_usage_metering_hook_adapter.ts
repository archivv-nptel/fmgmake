import { randomUUID } from "node:crypto";
import {
  type AdaptiveSamplingPolicy,
  type CollectorStatus,
  MAX_CPU_OVERHEAD_PERCENT,
  SLO_WINDOW_TABLE,
  type SamplingReason,
  type SloWindowQuery,
  type SloWindowRecord,
  type TelemetryIngestPayload,
  adaptiveSamplingPolicySchema,
  sloWindowRecordSchema,
} from "./r07_telemetry_error_usage_metering_hook_schema";

export interface AdaptiveSamplingDecision {
  sampled: boolean;
  reason: SamplingReason;
  tailOverride: boolean;
  headHashFraction: number;
  policy: AdaptiveSamplingPolicy;
}

export interface CpuOverheadState {
  currentPercent: number;
  maxBudgetPercent: number;
  withinBudget: boolean;
  circuitBreakerOpen: boolean;
}

export interface OtelExportPayload {
  exportId: string;
  tenantId: string;
  traceId: string;
  kind: TelemetryIngestPayload["kind"];
  occurredAt: string;
  sampling: AdaptiveSamplingDecision;
  payload: TelemetryIngestPayload;
}

export interface OtelExportReceipt {
  accepted: boolean;
  collectorEndpoint: string;
  exportedAt: string;
}

export interface OtelCollectorHealth {
  ok: boolean;
  latencyMs: number;
  endpoint: string;
  detail?: string;
}

export interface OtelCollectorTransport {
  exportTelemetry(record: OtelExportPayload): Promise<OtelExportReceipt>;
  healthCheck(): Promise<OtelCollectorHealth>;
  setAvailable?(available: boolean): void;
}

export class InMemoryR07OtelCollectorTransport implements OtelCollectorTransport {
  private available = true;
  private readonly exportedRecords: OtelExportPayload[] = [];
  private readonly endpoint: string;

  constructor(endpoint = "otlp://r07-collector.internal:4318/v1/traces") {
    this.endpoint = endpoint;
  }

  public setAvailable(available: boolean): void {
    this.available = available;
  }

  public isAvailable(): boolean {
    return this.available;
  }

  public getExportedRecords(tenantId?: string): readonly OtelExportPayload[] {
    if (!tenantId) {
      return [...this.exportedRecords];
    }
    return this.exportedRecords.filter((record) => record.tenantId === tenantId);
  }

  public clear(): void {
    this.exportedRecords.length = 0;
  }

  public async exportTelemetry(record: OtelExportPayload): Promise<OtelExportReceipt> {
    if (!this.available) {
      throw new Error("R07 OTel collector unavailable");
    }
    this.exportedRecords.push(record);
    return {
      accepted: true,
      collectorEndpoint: this.endpoint,
      exportedAt: new Date().toISOString(),
    };
  }

  public async healthCheck(): Promise<OtelCollectorHealth> {
    if (!this.available) {
      return {
        ok: false,
        latencyMs: 0,
        endpoint: this.endpoint,
        detail: "R07 OTel collector unreachable",
      };
    }
    return {
      ok: true,
      latencyMs: 4,
      endpoint: this.endpoint,
    };
  }
}

export class CpuInstrumentationTracker {
  private currentPercent: number;
  private readonly maxBudgetPercent: number;

  constructor(initialPercent = 0.4, maxBudgetPercent = MAX_CPU_OVERHEAD_PERCENT) {
    this.currentPercent = Math.max(0, initialPercent);
    this.maxBudgetPercent = Math.min(maxBudgetPercent, MAX_CPU_OVERHEAD_PERCENT);
  }

  public recordOverhead(percent: number): CpuOverheadState {
    this.currentPercent = Math.max(0, Math.round(percent * 1000) / 1000);
    return this.getState();
  }

  public getState(): CpuOverheadState {
    const withinBudget = this.currentPercent < this.maxBudgetPercent;
    return {
      currentPercent: this.currentPercent,
      maxBudgetPercent: this.maxBudgetPercent,
      withinBudget,
      circuitBreakerOpen: !withinBudget,
    };
  }

  public reset(initialPercent = 0.4): void {
    this.currentPercent = Math.max(0, initialPercent);
  }
}

/**
 * Deterministic FNV-1a 32-bit hash mapped to [0, 1) for reproducible head-based trace sampling.
 */
export function computeDeterministicHeadHashFraction(traceId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < traceId.length; i += 1) {
    hash ^= traceId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  return unsigned / 0x100000000;
}

/**
 * Head + Tail-based adaptive sampler:
 * - Tail-based 100% preservation for error traces, high-latency traces, and cost anomalies.
 * - CPU instrumentation overhead SLA guard (< 1.5%): sheds non-critical healthy traces when tripped.
 * - Deterministic head-based baseline sampling for healthy normal traces.
 */
export function evaluateAdaptiveSampling(
  payload: TelemetryIngestPayload,
  cpuCircuitBreakerOpen: boolean,
  defaultPolicy?: Partial<AdaptiveSamplingPolicy>
): AdaptiveSamplingDecision {
  const policy = adaptiveSamplingPolicySchema.parse({
    ...defaultPolicy,
    ...payload.samplingPolicy,
  });
  const headHashFraction = computeDeterministicHeadHashFraction(payload.traceId);

  const isErrorTrace = payload.kind === "error" || payload.span?.status === "error";
  if (isErrorTrace && policy.preserveErrorTraces) {
    return {
      sampled: true,
      reason: "error_trace_preserved",
      tailOverride: true,
      headHashFraction,
      policy,
    };
  }

  const isHighLatency =
    payload.span !== undefined && payload.span.durationMs >= policy.highLatencyThresholdMs;
  if (isHighLatency && policy.preserveHighLatencyTraces) {
    return {
      sampled: true,
      reason: "high_latency_preserved",
      tailOverride: true,
      headHashFraction,
      policy,
    };
  }

  const isCostAnomaly =
    payload.usageMeter !== undefined &&
    (payload.usageMeter.costAnomalyFlag ||
      payload.usageMeter.estimatedCostUsd >= policy.costAnomalyThresholdUsd);
  if (isCostAnomaly && policy.preserveCostAnomalies) {
    return {
      sampled: true,
      reason: "cost_anomaly_preserved",
      tailOverride: true,
      headHashFraction,
      policy,
    };
  }

  if (cpuCircuitBreakerOpen) {
    return {
      sampled: false,
      reason: "cpu_budget_shed",
      tailOverride: false,
      headHashFraction,
      policy,
    };
  }

  if (headHashFraction < policy.headSampleRate) {
    return {
      sampled: true,
      reason: "head_sampled",
      tailOverride: false,
      headHashFraction,
      policy,
    };
  }

  return {
    sampled: false,
    reason: "head_dropped",
    tailOverride: false,
    headHashFraction,
    policy,
  };
}

interface StoredSloObservation {
  tenantId: string;
  serviceName?: string;
  occurredAtMs: number;
  kind: TelemetryIngestPayload["kind"];
  sampled: boolean;
  reason: SamplingReason;
  isError: boolean;
  isHighLatency: boolean;
  isCostAnomaly: boolean;
  durationMs?: number;
  meterName?: string;
  usageQuantity?: number;
  estimatedCostUsd?: number;
}

export interface AdapterIngestOutcome {
  exportId: string;
  occurredAt: string;
  sampling: AdaptiveSamplingDecision;
  cpuOverhead: CpuOverheadState;
  collectorStatus: CollectorStatus;
  fallbackBuffered: boolean;
  exportReceipt?: OtelExportReceipt;
}

export interface R07TelemetryOtelAdapterOptions {
  transport?: OtelCollectorTransport;
  defaultPolicy?: Partial<AdaptiveSamplingPolicy>;
  initialCpuOverheadPercent?: number;
  maxFallbackBufferSize?: number;
}

function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1)
  );
  return Math.round(sortedValues[index] * 100) / 100;
}

export class R07TelemetryOtelAdapter {
  private readonly transport: OtelCollectorTransport;
  private readonly defaultPolicy: Partial<AdaptiveSamplingPolicy>;
  private readonly cpuTracker: CpuInstrumentationTracker;
  private readonly maxFallbackBufferSize: number;
  private readonly sloObservationsByTenant = new Map<string, StoredSloObservation[]>();
  private readonly fallbackBuffer: OtelExportPayload[] = [];
  private lastCollectorStatus: CollectorStatus = "healthy";

  constructor(options: R07TelemetryOtelAdapterOptions = {}) {
    this.transport = options.transport ?? new InMemoryR07OtelCollectorTransport();
    this.defaultPolicy = options.defaultPolicy ?? {};
    this.cpuTracker = new CpuInstrumentationTracker(options.initialCpuOverheadPercent ?? 0.4);
    this.maxFallbackBufferSize = options.maxFallbackBufferSize ?? 500;
  }

  public getTransport(): OtelCollectorTransport {
    return this.transport;
  }

  public setCollectorAvailable(available: boolean): void {
    if (typeof this.transport.setAvailable === "function") {
      this.transport.setAvailable(available);
    }
    this.lastCollectorStatus = available ? "healthy" : "degraded_fallback";
  }

  public getCpuOverheadState(): CpuOverheadState {
    return this.cpuTracker.getState();
  }

  public recordCpuOverhead(percent: number): CpuOverheadState {
    return this.cpuTracker.recordOverhead(percent);
  }

  public getFallbackBufferSize(tenantId?: string): number {
    if (!tenantId) {
      return this.fallbackBuffer.length;
    }
    return this.fallbackBuffer.filter((item) => item.tenantId === tenantId).length;
  }

  public async ingest(payload: TelemetryIngestPayload): Promise<AdapterIngestOutcome> {
    const cpuOverhead =
      payload.instrumentationCpuOverheadPercent !== undefined
        ? this.cpuTracker.recordOverhead(payload.instrumentationCpuOverheadPercent)
        : this.cpuTracker.getState();

    const sampling = evaluateAdaptiveSampling(payload, cpuOverhead.circuitBreakerOpen, this.defaultPolicy);

    const occurredAt = payload.occurredAt ?? payload.span?.startedAt ?? new Date().toISOString();
    const occurredAtMs = Date.parse(occurredAt);
    const exportId = `otel_${randomUUID()}`;

    const observation: StoredSloObservation = {
      tenantId: payload.tenantId,
      serviceName: payload.span?.serviceName,
      occurredAtMs: Number.isNaN(occurredAtMs) ? Date.now() : occurredAtMs,
      kind: payload.kind,
      sampled: sampling.sampled,
      reason: sampling.reason,
      isError: sampling.reason === "error_trace_preserved",
      isHighLatency: sampling.reason === "high_latency_preserved",
      isCostAnomaly: sampling.reason === "cost_anomaly_preserved",
      durationMs: payload.span?.durationMs,
      meterName: payload.usageMeter?.meterName,
      usageQuantity: payload.usageMeter?.quantity,
      estimatedCostUsd: payload.usageMeter?.estimatedCostUsd,
    };

    const existing = this.sloObservationsByTenant.get(payload.tenantId) ?? [];
    existing.push(observation);
    this.sloObservationsByTenant.set(payload.tenantId, existing);

    if (!sampling.sampled) {
      const health = await this.safeHealthCheck();
      this.lastCollectorStatus = health.ok ? "healthy" : "degraded_fallback";
      return {
        exportId,
        occurredAt,
        sampling,
        cpuOverhead,
        collectorStatus: this.lastCollectorStatus,
        fallbackBuffered: false,
      };
    }

    const exportPayload: OtelExportPayload = {
      exportId,
      tenantId: payload.tenantId,
      traceId: payload.traceId,
      kind: payload.kind,
      occurredAt,
      sampling,
      payload,
    };

    try {
      const exportReceipt = await this.transport.exportTelemetry(exportPayload);
      this.lastCollectorStatus = "healthy";
      return {
        exportId,
        occurredAt,
        sampling,
        cpuOverhead,
        collectorStatus: "healthy",
        fallbackBuffered: false,
        exportReceipt,
      };
    } catch {
      // [SES-2] Graceful fallback when R07 OTel collector is unavailable: buffer locally without failing the caller.
      this.lastCollectorStatus = "degraded_fallback";
      if (this.fallbackBuffer.length >= this.maxFallbackBufferSize) {
        this.fallbackBuffer.shift();
      }
      this.fallbackBuffer.push(exportPayload);
      return {
        exportId,
        occurredAt,
        sampling,
        cpuOverhead,
        collectorStatus: "degraded_fallback",
        fallbackBuffered: true,
      };
    }
  }

  public async flushFallbackBuffer(): Promise<{ flushed: number; remaining: number }> {
    let flushed = 0;
    while (this.fallbackBuffer.length > 0) {
      const next = this.fallbackBuffer[0];
      try {
        await this.transport.exportTelemetry(next);
        this.fallbackBuffer.shift();
        flushed += 1;
        this.lastCollectorStatus = "healthy";
      } catch {
        this.lastCollectorStatus = "degraded_fallback";
        break;
      }
    }
    return { flushed, remaining: this.fallbackBuffer.length };
  }

  public async checkCollectorHealth(): Promise<OtelCollectorHealth> {
    const health = await this.safeHealthCheck();
    this.lastCollectorStatus = health.ok ? "healthy" : "degraded_fallback";
    return health;
  }

  public async querySloWindow(query: SloWindowQuery, nowMs = Date.now()): Promise<SloWindowRecord> {
    const windowStartMs = nowMs - query.windowMinutes * 60_000;
    const tenantRecords = this.sloObservationsByTenant.get(query.tenantId) ?? [];
    const filtered = tenantRecords.filter((entry) => {
      if (entry.occurredAtMs < windowStartMs || entry.occurredAtMs > nowMs + 60_000) {
        return false;
      }
      if (query.serviceName && entry.serviceName !== query.serviceName) {
        return false;
      }
      return true;
    });

    const totalEvents = filtered.length;
    let sampledEvents = 0;
    let droppedEvents = 0;
    let shedEvents = 0;
    let errorCount = 0;
    let highLatencyCount = 0;
    let costAnomalyCount = 0;
    const durations: number[] = [];
    let totalQuantity = 0;
    let totalEstimatedCostUsd = 0;
    const byMeter: Record<string, number> = {};

    for (const item of filtered) {
      if (item.sampled) {
        sampledEvents += 1;
      } else if (item.reason === "cpu_budget_shed") {
        shedEvents += 1;
      } else {
        droppedEvents += 1;
      }
      if (item.isError) {
        errorCount += 1;
      }
      if (item.isHighLatency) {
        highLatencyCount += 1;
      }
      if (item.isCostAnomaly) {
        costAnomalyCount += 1;
      }
      if (item.durationMs !== undefined) {
        durations.push(item.durationMs);
      }
      if (item.usageQuantity !== undefined) {
        totalQuantity += item.usageQuantity;
      }
      if (item.estimatedCostUsd !== undefined) {
        totalEstimatedCostUsd += item.estimatedCostUsd;
      }
      if (item.meterName && item.usageQuantity !== undefined) {
        byMeter[item.meterName] = (byMeter[item.meterName] ?? 0) + item.usageQuantity;
      }
    }

    durations.sort((a, b) => a - b);
    const health = query.includeHealth ? await this.safeHealthCheck() : undefined;
    const collectorStatus: CollectorStatus =
      health !== undefined ? (health.ok ? "healthy" : "degraded_fallback") : this.lastCollectorStatus;
    this.lastCollectorStatus = collectorStatus;

    const errorRate = totalEvents === 0 ? 0 : Math.round((errorCount / totalEvents) * 10_000) / 10_000;

    return sloWindowRecordSchema.parse({
      table: SLO_WINDOW_TABLE,
      windowId: `slo_${query.tenantId}_${query.windowMinutes}m_${Math.floor(nowMs / 60_000)}`,
      tenantId: query.tenantId,
      windowMinutes: query.windowMinutes,
      windowStart: new Date(windowStartMs).toISOString(),
      windowEnd: new Date(nowMs).toISOString(),
      totalEvents,
      sampledEvents,
      droppedEvents,
      shedEvents,
      errorCount,
      errorRate,
      highLatencyCount,
      costAnomalyCount,
      latencyMs: {
        p50: computePercentile(durations, 50),
        p95: computePercentile(durations, 95),
        p99: computePercentile(durations, 99),
      },
      usageTotals: {
        totalQuantity: Math.round(totalQuantity * 1000) / 1000,
        totalEstimatedCostUsd: Math.round(totalEstimatedCostUsd * 10_000) / 10_000,
        byMeter,
      },
      cpuOverhead: this.cpuTracker.getState(),
      collectorStatus,
      fallbackBufferedCount: this.getFallbackBufferSize(query.tenantId),
    });
  }

  public reset(): void {
    this.sloObservationsByTenant.clear();
    this.fallbackBuffer.length = 0;
    this.cpuTracker.reset();
    this.lastCollectorStatus = "healthy";
    if (this.transport instanceof InMemoryR07OtelCollectorTransport) {
      this.transport.clear();
      this.transport.setAvailable(true);
    }
  }

  private async safeHealthCheck(): Promise<OtelCollectorHealth> {
    try {
      return await this.transport.healthCheck();
    } catch (error) {
      return {
        ok: false,
        latencyMs: 0,
        endpoint: "otlp://r07-collector.internal:4318/v1/traces",
        detail: error instanceof Error ? error.message : "R07 OTel collector health check failed",
      };
    }
  }
}
