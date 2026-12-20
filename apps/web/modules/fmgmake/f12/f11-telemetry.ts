import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import { type TelemetryRecordInput } from "./schemas";

export const F11_CLOUDEVENT_TYPE = "com.meridian.r22.r07_telemetry_error_usage_metering_hook.v1";

export type SloHealthStatus = "healthy" | "warning" | "breached";

export interface TelemetrySloRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly serviceName: string;
  readonly traceId: string;
  readonly latencyMs: number;
  readonly isError: boolean;
  readonly costUsdMicros: number;
  readonly sampled: boolean;
  readonly samplingReason: string;
  readonly digestHmac: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface TelemetrySloRepository {
  upsert(data: Omit<TelemetrySloRecord, "id" | "createdAt">): Promise<TelemetrySloRecord>;
  list(tenantId: string, serviceName?: string, limit?: number): Promise<TelemetrySloRecord[]>;
  deleteByTraceId(tenantId: string, traceId: string): Promise<boolean>;
}

export interface TelemetrySloSummary {
  readonly tenantId: string;
  readonly degraded: boolean;
  readonly totalTraces: number;
  readonly sampledTraces: number;
  readonly errorTraces: number;
  readonly totalCostUsdMicros: number;
  readonly p95LatencyMs: number;
  readonly sloStatus: SloHealthStatus;
  readonly records: TelemetrySloRecord[];
}

export function computeSloHealth(summary: {
  totalTraces: number;
  errorTraces: number;
  p95LatencyMs: number;
}): SloHealthStatus {
  const errorRate = summary.totalTraces === 0 ? 0 : summary.errorTraces / summary.totalTraces;
  if (errorRate >= 0.05 || summary.p95LatencyMs >= 1000) {
    return "breached";
  }
  if (errorRate >= 0.01 || summary.p95LatencyMs >= 500) {
    return "warning";
  }
  return "healthy";
}

function deterministicBucket(hexDigest: string): number {
  const prefix = hexDigest.slice(0, 8);
  const parsed = Number.parseInt(prefix, 16);
  return parsed / 0xffffffff;
}

export class ProductionTelemetryService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: TelemetrySloRepository,
    private readonly signingSecret: string
  ) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async ingestTrace(
    tenantId: string,
    input: TelemetryRecordInput
  ): Promise<{ record: TelemetrySloRecord; cloudEvent: Record<string, unknown>; degraded: boolean }> {
    const degraded = this.isDegraded(tenantId);
    const canonical = `${tenantId}:${input.serviceName}:${input.traceId}:${input.latencyMs}:${input.isError}:${input.costUsdMicros}`;
    const hmacKey = await derivePurposeKeyHex(this.signingSecret, "hmac-signing");
    const digestHmac = await signHmacSha256(hmacKey, canonical);

    let sampled = false;
    let samplingReason = "head_dropped";

    if (input.isError) {
      sampled = true;
      samplingReason = "tail_error_preserved";
    } else if (input.latencyMs >= input.highLatencyThresholdMs) {
      sampled = true;
      samplingReason = "tail_high_latency_preserved";
    } else if (input.costUsdMicros >= input.costAnomalyThresholdMicros) {
      sampled = true;
      samplingReason = "tail_cost_anomaly_preserved";
    } else if (degraded) {
      sampled = false;
      samplingReason = "degraded_non_critical_shed";
    } else if (deterministicBucket(digestHmac) <= input.headSampleRate) {
      sampled = true;
      samplingReason = "head_sampled";
    }

    const cloudEventId = `ce-f11-${digestHmac.slice(0, 16)}`;
    const record = await this.repo.upsert({
      tenantId,
      serviceName: input.serviceName,
      traceId: input.traceId,
      latencyMs: input.latencyMs,
      isError: input.isError,
      costUsdMicros: input.costUsdMicros,
      sampled,
      samplingReason,
      digestHmac,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:r07-telemetry",
      type: F11_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${input.serviceName}/${input.traceId}`,
      time: record.createdAt.toISOString(),
      data: {
        tenantId,
        serviceName: record.serviceName,
        traceId: record.traceId,
        sampled: record.sampled,
        samplingReason: record.samplingReason,
        latencyMs: record.latencyMs,
        isError: record.isError,
        costUsdMicros: record.costUsdMicros,
      },
    };

    return { record, cloudEvent, degraded };
  }

  async getSummary(tenantId: string, serviceName?: string): Promise<TelemetrySloSummary> {
    const records = await this.repo.list(tenantId, serviceName, 100);
    const latencies = records.map((r) => r.latencyMs).sort((a, b) => a - b);
    const p95Index =
      latencies.length === 0 ? 0 : Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95));
    const totalTraces = records.length;
    const errorTraces = records.filter((r) => r.isError).length;
    const p95LatencyMs = latencies.length === 0 ? 0 : latencies[p95Index];

    return {
      tenantId,
      degraded: this.isDegraded(tenantId),
      totalTraces,
      sampledTraces: records.filter((r) => r.sampled).length,
      errorTraces,
      totalCostUsdMicros: records.reduce((sum, r) => sum + r.costUsdMicros, 0),
      p95LatencyMs,
      sloStatus: computeSloHealth({ totalTraces, errorTraces, p95LatencyMs }),
      records,
    };
  }

  async getTraceById(tenantId: string, id: string): Promise<TelemetrySloRecord | null> {
    const records = await this.repo.list(tenantId, undefined, 200);
    return records.find((r) => r.id === id || r.traceId === id) ?? null;
  }

  async deleteTrace(tenantId: string, traceId: string): Promise<boolean> {
    return this.repo.deleteByTraceId(tenantId, traceId);
  }
}
