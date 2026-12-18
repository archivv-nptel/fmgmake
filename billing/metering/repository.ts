import {
  type EntitlementRecord,
  type RecordedMeterUsageEvent,
  type ThresholdAlert,
  type ThresholdState,
  USAGE_PRECISION_SCALE,
  type UsageRollupRecord,
} from "./types";

export function toMicros(quantity: number): number {
  if (!Number.isFinite(quantity) || quantity < 0) {
    throw new RangeError("Usage quantity must be a finite non-negative number.");
  }
  return Math.round(quantity * USAGE_PRECISION_SCALE);
}

export function fromMicros(micros: number): number {
  return Number((micros / USAGE_PRECISION_SCALE).toFixed(6));
}

export function resolveBillingPeriodKey(timestampIso: string): string {
  const parsed = new Date(timestampIso);
  if (Number.isNaN(parsed.getTime())) {
    throw new RangeError(`Invalid ISO timestamp: ${timestampIso}`);
  }
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export interface BillingMeteringRepository {
  upsertEntitlement(record: EntitlementRecord): EntitlementRecord;
  getEntitlement(organizationId: string, metricKey: string): EntitlementRecord | undefined;
  listEntitlements(organizationId: string): readonly EntitlementRecord[];
  findEventByIdempotencyKey(
    organizationId: string,
    idempotencyKey: string
  ): RecordedMeterUsageEvent | undefined;
  saveEvent(event: RecordedMeterUsageEvent): RecordedMeterUsageEvent;
  listEvents(
    organizationId: string,
    periodKey?: string,
    metricKey?: string
  ): readonly RecordedMeterUsageEvent[];
  getRollup(organizationId: string, periodKey: string, metricKey: string): UsageRollupRecord | undefined;
  saveRollup(rollup: UsageRollupRecord): UsageRollupRecord;
  listRollups(organizationId: string, periodKey?: string): readonly UsageRollupRecord[];
  saveAlert(alert: ThresholdAlert): ThresholdAlert;
  listAlerts(organizationId: string, periodKey?: string): readonly ThresholdAlert[];
  hasAlert(
    organizationId: string,
    periodKey: string,
    metricKey: string,
    state: Exclude<ThresholdState, "ok">
  ): boolean;
  clear(): void;
}

function tenantKey(organizationId: string, ...parts: readonly string[]): string {
  return [organizationId, ...parts].join("::");
}

export class InMemoryBillingMeteringRepository implements BillingMeteringRepository {
  private readonly entitlements = new Map<string, EntitlementRecord>();
  private readonly eventsByIdempotency = new Map<string, RecordedMeterUsageEvent>();
  private readonly eventsByOrg = new Map<string, RecordedMeterUsageEvent[]>();
  private readonly rollups = new Map<string, UsageRollupRecord>();
  private readonly alertsByOrg = new Map<string, ThresholdAlert[]>();
  private readonly alertDedupe = new Set<string>();

  upsertEntitlement(record: EntitlementRecord): EntitlementRecord {
    const key = tenantKey(record.organizationId, record.metricKey);
    this.entitlements.set(key, record);
    return record;
  }

  getEntitlement(organizationId: string, metricKey: string): EntitlementRecord | undefined {
    return this.entitlements.get(tenantKey(organizationId, metricKey));
  }

  listEntitlements(organizationId: string): readonly EntitlementRecord[] {
    const results: EntitlementRecord[] = [];
    for (const record of this.entitlements.values()) {
      if (record.organizationId === organizationId) {
        results.push(record);
      }
    }
    return results;
  }

  findEventByIdempotencyKey(
    organizationId: string,
    idempotencyKey: string
  ): RecordedMeterUsageEvent | undefined {
    return this.eventsByIdempotency.get(tenantKey(organizationId, idempotencyKey));
  }

  saveEvent(event: RecordedMeterUsageEvent): RecordedMeterUsageEvent {
    const key = tenantKey(event.organizationId, event.idempotencyKey);
    this.eventsByIdempotency.set(key, event);
    const existing = this.eventsByOrg.get(event.organizationId);
    if (existing) {
      existing.push(event);
    } else {
      this.eventsByOrg.set(event.organizationId, [event]);
    }
    return event;
  }

  listEvents(
    organizationId: string,
    periodKey?: string,
    metricKey?: string
  ): readonly RecordedMeterUsageEvent[] {
    const orgEvents = this.eventsByOrg.get(organizationId) ?? [];
    return orgEvents.filter((event) => {
      if (periodKey !== undefined && event.periodKey !== periodKey) {
        return false;
      }
      if (metricKey !== undefined && event.metricKey !== metricKey) {
        return false;
      }
      return true;
    });
  }

  getRollup(organizationId: string, periodKey: string, metricKey: string): UsageRollupRecord | undefined {
    return this.rollups.get(tenantKey(organizationId, periodKey, metricKey));
  }

  saveRollup(rollup: UsageRollupRecord): UsageRollupRecord {
    const key = tenantKey(rollup.organizationId, rollup.periodKey, rollup.metricKey);
    this.rollups.set(key, rollup);
    return rollup;
  }

  listRollups(organizationId: string, periodKey?: string): readonly UsageRollupRecord[] {
    const results: UsageRollupRecord[] = [];
    for (const rollup of this.rollups.values()) {
      if (rollup.organizationId !== organizationId) {
        continue;
      }
      if (periodKey !== undefined && rollup.periodKey !== periodKey) {
        continue;
      }
      results.push(rollup);
    }
    return results;
  }

  saveAlert(alert: ThresholdAlert): ThresholdAlert {
    const dedupeKey = tenantKey(alert.organizationId, alert.periodKey, alert.metricKey, alert.state);
    this.alertDedupe.add(dedupeKey);
    const existing = this.alertsByOrg.get(alert.organizationId);
    if (existing) {
      existing.push(alert);
    } else {
      this.alertsByOrg.set(alert.organizationId, [alert]);
    }
    return alert;
  }

  listAlerts(organizationId: string, periodKey?: string): readonly ThresholdAlert[] {
    const orgAlerts = this.alertsByOrg.get(organizationId) ?? [];
    if (periodKey === undefined) {
      return [...orgAlerts];
    }
    return orgAlerts.filter((alert) => alert.periodKey === periodKey);
  }

  hasAlert(
    organizationId: string,
    periodKey: string,
    metricKey: string,
    state: Exclude<ThresholdState, "ok">
  ): boolean {
    return this.alertDedupe.has(tenantKey(organizationId, periodKey, metricKey, state));
  }

  clear(): void {
    this.entitlements.clear();
    this.eventsByIdempotency.clear();
    this.eventsByOrg.clear();
    this.rollups.clear();
    this.alertsByOrg.clear();
    this.alertDedupe.clear();
  }
}
