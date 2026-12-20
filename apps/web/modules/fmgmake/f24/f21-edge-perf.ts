import { sha256Hex } from "../crypto";
import { type PerfBenchmarkInput } from "./schemas";

export const F21_CLOUDEVENT_TYPE = "com.meridian.r22.edge_caching_streaming_latency_optimization.v1";

export interface PerfBenchmarkRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly cacheKey: string;
  readonly baselineP95Ms: number;
  readonly optimizedP95Ms: number;
  readonly reductionPct: number;
  readonly coalescedRequests: number;
  readonly cacheHit: boolean;
  readonly degradedBypass: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface PerfBenchmarkRepository {
  create(data: Omit<PerfBenchmarkRecord, "id" | "createdAt">): Promise<PerfBenchmarkRecord>;
  list(tenantId: string, cacheKey?: string, limit?: number): Promise<PerfBenchmarkRecord[]>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

export class ProductionEdgePerfService {
  private readonly degradedTenants = new Set<string>();
  private readonly inFlight = new Map<string, Promise<PerfBenchmarkRecord>>();

  constructor(private readonly repo: PerfBenchmarkRepository) {}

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

  async recordBenchmark(
    tenantId: string,
    input: PerfBenchmarkInput
  ): Promise<{
    record: PerfBenchmarkRecord;
    meetsSla: boolean;
    cloudEvent: Record<string, unknown>;
    degraded: boolean;
  }> {
    const degraded = this.isDegraded(tenantId);
    const reductionPct = Number(
      (((input.baselineP95Ms - input.optimizedP95Ms) / Math.max(1, input.baselineP95Ms)) * 100).toFixed(2)
    );
    const digest = await sha256Hex(
      `${tenantId}:${input.cacheKey}:${input.baselineP95Ms}:${input.optimizedP95Ms}`
    );
    const cloudEventId = `ce-f21-${digest.slice(0, 16)}`;

    const flightKey = `${tenantId}:${input.cacheKey}`;
    let pending = this.inFlight.get(flightKey);
    if (!pending) {
      pending = this.repo
        .create({
          tenantId,
          cacheKey: input.cacheKey,
          baselineP95Ms: input.baselineP95Ms,
          optimizedP95Ms: input.optimizedP95Ms,
          reductionPct,
          coalescedRequests: input.coalescedRequests,
          cacheHit: degraded ? false : input.cacheHit,
          degradedBypass: degraded,
          cloudEventId,
        })
        .finally(() => {
          this.inFlight.delete(flightKey);
        });
      this.inFlight.set(flightKey, pending);
    }
    const record = await pending;

    const meetsSla = !degraded && record.reductionPct >= 40;
    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:core-perf",
      type: F21_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.cacheKey}`,
      time: record.createdAt.toISOString(),
      data: {
        tenantId,
        cacheKey: record.cacheKey,
        reductionPct: record.reductionPct,
        meetsSla,
        degradedBypass: record.degradedBypass,
      },
    };

    return { record, meetsSla, cloudEvent, degraded };
  }

  async listBenchmarks(
    tenantId: string,
    cacheKey?: string
  ): Promise<{ degraded: boolean; records: PerfBenchmarkRecord[] }> {
    const records = await this.repo.list(tenantId, cacheKey, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getBenchmarkById(tenantId: string, id: string): Promise<PerfBenchmarkRecord | null> {
    const records = await this.repo.list(tenantId, undefined, 100);
    return records.find((record) => record.tenantId === tenantId && record.id === id) ?? null;
  }

  async deleteBenchmark(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
