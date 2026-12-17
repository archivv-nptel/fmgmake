import {
  type BiEngineHealthStatus,
  type CachedDashboardSnapshot,
  type CloudEventRecord,
  type ReportScheduleRecord,
  type ScheduleStatus,
} from "./types";

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function toHex8(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

export function deterministicHexDigest(input: string): string {
  const laneA = fnv1a32(`a:${input}`, 0x811c9dc5);
  const laneB = fnv1a32(`b:${input}:${laneA}`, 0x9e3779b9);
  const laneC = fnv1a32(`c:${input}:${laneB}`, 0x85ebca6b);
  const laneD = fnv1a32(`d:${input}:${laneC}`, 0xc2b2ae35);
  return `${toHex8(laneA)}${toHex8(laneB)}${toHex8(laneC)}${toHex8(laneD)}`;
}

export class BiAnalyticsRepository {
  private readonly schedules = new Map<string, ReportScheduleRecord>();
  private readonly snapshots = new Map<string, CachedDashboardSnapshot>();
  private readonly cloudEvents: CloudEventRecord[] = [];
  private readonly renderLatenciesMs: number[] = [];
  private engineHealth: BiEngineHealthStatus = "healthy";

  private snapshotKey(tenantId: string, dashboardId: string): string {
    return `${tenantId}::${dashboardId}`;
  }

  public createSchedule(record: ReportScheduleRecord): ReportScheduleRecord {
    this.schedules.set(record.id, record);
    return record;
  }

  public getScheduleById(tenantId: string, scheduleId: string): ReportScheduleRecord | null {
    const found = this.schedules.get(scheduleId);
    if (!found || found.tenantId !== tenantId) {
      return null;
    }
    return found;
  }

  public listSchedulesByTenant(tenantId: string, dashboardId?: string): readonly ReportScheduleRecord[] {
    const matched: ReportScheduleRecord[] = [];
    for (const schedule of this.schedules.values()) {
      if (schedule.tenantId !== tenantId) {
        continue;
      }
      if (dashboardId && schedule.dashboardId !== dashboardId) {
        continue;
      }
      matched.push(schedule);
    }
    return matched.toSorted((a, b) => a.createdAtIso.localeCompare(b.createdAtIso));
  }

  public updateScheduleStatus(
    tenantId: string,
    scheduleId: string,
    status: ScheduleStatus,
    updatedAtIso: string
  ): ReportScheduleRecord | null {
    const existing = this.getScheduleById(tenantId, scheduleId);
    if (!existing) {
      return null;
    }
    const updated: ReportScheduleRecord = {
      ...existing,
      status,
      updatedAtIso,
    };
    this.schedules.set(scheduleId, updated);
    return updated;
  }

  public saveSnapshot(snapshot: CachedDashboardSnapshot): CachedDashboardSnapshot {
    const key = this.snapshotKey(snapshot.tenantId, snapshot.dashboardId);
    this.snapshots.set(key, snapshot);
    return snapshot;
  }

  public getLatestSnapshot(tenantId: string, dashboardId: string): CachedDashboardSnapshot | null {
    const key = this.snapshotKey(tenantId, dashboardId);
    return this.snapshots.get(key) ?? null;
  }

  public appendCloudEvent(event: CloudEventRecord): CloudEventRecord {
    this.cloudEvents.push(event);
    return event;
  }

  public listCloudEvents(tenantId?: string): readonly CloudEventRecord[] {
    if (!tenantId) {
      return [...this.cloudEvents];
    }
    return this.cloudEvents.filter((evt) => evt.tenantid === tenantId);
  }

  public recordRenderLatency(latencyMs: number): void {
    const normalized = Math.max(0, Math.round(latencyMs * 100) / 100);
    this.renderLatenciesMs.push(normalized);
  }

  public getRenderLatencies(): readonly number[] {
    return [...this.renderLatenciesMs];
  }

  public setEngineHealth(status: BiEngineHealthStatus): void {
    this.engineHealth = status;
  }

  public getEngineHealth(): BiEngineHealthStatus {
    return this.engineHealth;
  }
}
