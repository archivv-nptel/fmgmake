import {
  type AudioMediaSessionRecord,
  type MultimodalCloudEvent,
  type SlaMetricsSummary,
  TTFA_SLA_MS,
} from "./types";

export interface SessionUpdatePatch {
  readonly status?: AudioMediaSessionRecord["status"];
  readonly deliveryMode?: AudioMediaSessionRecord["deliveryMode"];
  readonly lastTranscript?: string;
  readonly chunkCount?: number;
  readonly lastTtfaMs?: number | null;
  readonly slaBreachCount?: number;
  readonly vadEndpointCount?: number;
  readonly routedCommandCount?: number;
  readonly updatedAt: string;
}

export interface AudioMediaSessionRepository {
  saveSession(record: AudioMediaSessionRecord): AudioMediaSessionRecord;
  findById(sessionId: string): AudioMediaSessionRecord | undefined;
  updateSession(sessionId: string, patch: SessionUpdatePatch): AudioMediaSessionRecord | undefined;
  listByTenant(tenantId: string): readonly AudioMediaSessionRecord[];
  recordTtfaSample(tenantId: string, ttfaMs: number): void;
  getSlaSummary(tenantId: string): SlaMetricsSummary;
  appendCloudEvent(event: MultimodalCloudEvent): void;
  listCloudEvents(tenantId: string): readonly MultimodalCloudEvent[];
}

function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const rank = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const boundedIndex = Math.max(0, Math.min(rank, sortedValues.length - 1));
  return sortedValues[boundedIndex] ?? 0;
}

export class InMemoryAudioMediaSessionRepository implements AudioMediaSessionRepository {
  private readonly sessions = new Map<string, AudioMediaSessionRecord>();
  private readonly ttfaSamplesByTenant = new Map<string, number[]>();
  private readonly cloudEvents: MultimodalCloudEvent[] = [];

  saveSession(record: AudioMediaSessionRecord): AudioMediaSessionRecord {
    this.sessions.set(record.sessionId, record);
    return record;
  }

  findById(sessionId: string): AudioMediaSessionRecord | undefined {
    return this.sessions.get(sessionId);
  }

  updateSession(sessionId: string, patch: SessionUpdatePatch): AudioMediaSessionRecord | undefined {
    const existing = this.sessions.get(sessionId);
    if (!existing) {
      return undefined;
    }
    const updated: AudioMediaSessionRecord = {
      ...existing,
      status: patch.status ?? existing.status,
      deliveryMode: patch.deliveryMode ?? existing.deliveryMode,
      lastTranscript: patch.lastTranscript ?? existing.lastTranscript,
      chunkCount: patch.chunkCount ?? existing.chunkCount,
      lastTtfaMs: patch.lastTtfaMs !== undefined ? patch.lastTtfaMs : existing.lastTtfaMs,
      slaBreachCount: patch.slaBreachCount ?? existing.slaBreachCount,
      vadEndpointCount: patch.vadEndpointCount ?? existing.vadEndpointCount,
      routedCommandCount: patch.routedCommandCount ?? existing.routedCommandCount,
      updatedAt: patch.updatedAt,
    };
    this.sessions.set(sessionId, updated);
    return updated;
  }

  listByTenant(tenantId: string): readonly AudioMediaSessionRecord[] {
    const matching: AudioMediaSessionRecord[] = [];
    for (const record of this.sessions.values()) {
      if (record.tenantId === tenantId) {
        matching.push(record);
      }
    }
    return matching.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  recordTtfaSample(tenantId: string, ttfaMs: number): void {
    const existing = this.ttfaSamplesByTenant.get(tenantId);
    if (existing) {
      existing.push(ttfaMs);
      return;
    }
    this.ttfaSamplesByTenant.set(tenantId, [ttfaMs]);
  }

  getSlaSummary(tenantId: string): SlaMetricsSummary {
    const rawSamples = this.ttfaSamplesByTenant.get(tenantId) ?? [];
    const sorted = rawSamples.toSorted((a, b) => a - b);
    const totalSamples = sorted.length;

    let withinSlaCount = 0;
    for (const sample of sorted) {
      if (sample < TTFA_SLA_MS) {
        withinSlaCount += 1;
      }
    }

    const breachCount = totalSamples - withinSlaCount;
    const complianceRate = totalSamples === 0 ? 1 : Number((withinSlaCount / totalSamples).toFixed(4));
    const maxTtfaMs = totalSamples === 0 ? 0 : (sorted[totalSamples - 1] ?? 0);

    return {
      slaTargetMs: TTFA_SLA_MS,
      totalSamples,
      withinSlaCount,
      breachCount,
      complianceRate,
      p50TtfaMs: computePercentile(sorted, 50),
      p95TtfaMs: computePercentile(sorted, 95),
      maxTtfaMs,
    };
  }

  appendCloudEvent(event: MultimodalCloudEvent): void {
    this.cloudEvents.push(event);
  }

  listCloudEvents(tenantId: string): readonly MultimodalCloudEvent[] {
    const filtered: MultimodalCloudEvent[] = [];
    for (const event of this.cloudEvents) {
      if (event.data.tenantId === tenantId) {
        filtered.push(event);
      }
    }
    return filtered;
  }
}
