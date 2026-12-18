import {
  type BrandedDomainPolicy,
  type CommsCloudEvent,
  DELIVERY_LOG_TABLE,
  type DeliveryLogRecord,
  type DeliveryStatus,
  type SpoolEntryStatus,
  type SpoolQueueEntry,
  type SuppressionRecord,
} from "./types";

export interface DeliveryLogFilter {
  readonly tenantId: string;
  readonly threadId?: string;
  readonly status?: DeliveryStatus;
}

export class CommsDeliveryLogRepository {
  readonly tableName = DELIVERY_LOG_TABLE;
  private readonly deliveryLogs = new Map<string, DeliveryLogRecord>();
  private readonly suppressions = new Map<string, SuppressionRecord>();
  private readonly spoolQueue = new Map<string, SpoolQueueEntry>();
  private readonly cloudEvents: CommsCloudEvent[] = [];
  private readonly domainPolicies = new Map<string, BrandedDomainPolicy>();
  private readonly latenciesMs: number[] = [];

  saveDeliveryLog(record: DeliveryLogRecord): DeliveryLogRecord {
    this.deliveryLogs.set(record.id, record);
    return record;
  }

  getDeliveryLogById(tenantId: string, id: string): DeliveryLogRecord | null {
    const record = this.deliveryLogs.get(id);
    if (!record || record.tenantId !== tenantId) {
      return null;
    }
    return record;
  }

  findOutboundByMessageId(tenantId: string, messageId: string): DeliveryLogRecord | null {
    for (const record of this.deliveryLogs.values()) {
      if (record.tenantId === tenantId && record.direction === "outbound" && record.messageId === messageId) {
        return record;
      }
    }
    return null;
  }

  listDeliveryLogs(filter: DeliveryLogFilter): readonly DeliveryLogRecord[] {
    const matched: DeliveryLogRecord[] = [];
    for (const record of this.deliveryLogs.values()) {
      if (record.tenantId !== filter.tenantId) {
        continue;
      }
      if (filter.threadId !== undefined && record.threadId !== filter.threadId) {
        continue;
      }
      if (filter.status !== undefined && record.status !== filter.status) {
        continue;
      }
      matched.push(record);
    }
    return matched.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  saveSuppression(record: SuppressionRecord): SuppressionRecord {
    const key = buildSuppressionKey(record.tenantId, record.email);
    this.suppressions.set(key, record);
    return record;
  }

  getSuppression(tenantId: string, email: string): SuppressionRecord | null {
    const key = buildSuppressionKey(tenantId, email);
    return this.suppressions.get(key) ?? null;
  }

  removeSuppression(tenantId: string, email: string): boolean {
    const key = buildSuppressionKey(tenantId, email);
    return this.suppressions.delete(key);
  }

  listSuppressions(tenantId: string): readonly SuppressionRecord[] {
    const matched: SuppressionRecord[] = [];
    for (const record of this.suppressions.values()) {
      if (record.tenantId === tenantId) {
        matched.push(record);
      }
    }
    return matched.toSorted((a, b) => a.email.localeCompare(b.email));
  }

  saveSpoolEntry(entry: SpoolQueueEntry): SpoolQueueEntry {
    this.spoolQueue.set(entry.id, entry);
    return entry;
  }

  listSpoolEntries(tenantId: string, status?: SpoolEntryStatus): readonly SpoolQueueEntry[] {
    const matched: SpoolQueueEntry[] = [];
    for (const entry of this.spoolQueue.values()) {
      if (entry.tenantId !== tenantId) {
        continue;
      }
      if (status !== undefined && entry.status !== status) {
        continue;
      }
      matched.push(entry);
    }
    return matched.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  appendCloudEvent(event: CommsCloudEvent): CommsCloudEvent {
    this.cloudEvents.push(event);
    return event;
  }

  listCloudEvents(tenantId: string): readonly CommsCloudEvent[] {
    return this.cloudEvents
      .filter((event) => event.tenantid === tenantId)
      .toSorted((a, b) => a.time.localeCompare(b.time));
  }

  saveDomainPolicy(policy: BrandedDomainPolicy): BrandedDomainPolicy {
    this.domainPolicies.set(policy.tenantId, policy);
    return policy;
  }

  getDomainPolicy(tenantId: string): BrandedDomainPolicy {
    const existing = this.domainPolicies.get(tenantId);
    if (existing) {
      return existing;
    }
    const sanitizedTenant = tenantId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    return {
      tenantId,
      domain: `${sanitizedTenant}.mail.meridian.local`,
      dkimSelector: "r25edge1",
      dkimKeyId: `dkim-${sanitizedTenant}-v1`,
      mtaStsMode: "enforce",
      mtaStsMaxAgeSeconds: 86400,
      mxHosts: [`mx1.${sanitizedTenant}.mail.meridian.local`, "mx-edge.meridian.local"],
      fromAddress: `notifications@${sanitizedTenant}.mail.meridian.local`,
      fromDisplayName: `Meridian ${tenantId}`,
    };
  }

  recordLatency(latencyMs: number): void {
    this.latenciesMs.push(latencyMs);
  }

  listLatencies(): readonly number[] {
    return [...this.latenciesMs];
  }
}

function buildSuppressionKey(tenantId: string, email: string): string {
  return `${tenantId}::${email.trim().toLowerCase()}`;
}
