import type { OcrCloudEvent, OcrExtractionJobRecord, OcrJobRepository } from "./types";

function compareByCreatedDesc(
  a: { readonly createdAtIso: string; readonly id: string },
  b: { readonly createdAtIso: string; readonly id: string }
): number {
  const timeCmp = b.createdAtIso.localeCompare(a.createdAtIso);
  if (timeCmp !== 0) {
    return timeCmp;
  }
  return b.id.localeCompare(a.id);
}

function compareEventsDesc(a: OcrCloudEvent, b: OcrCloudEvent): number {
  const timeCmp = b.time.localeCompare(a.time);
  if (timeCmp !== 0) {
    return timeCmp;
  }
  return b.id.localeCompare(a.id);
}

function normalizeLimit(limit: number | undefined, defaultLimit: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return defaultLimit;
  }
  const floored = Math.floor(limit);
  if (floored < 1) {
    return 1;
  }
  return Math.min(floored, 500);
}

export class InMemoryOcrJobRepository implements OcrJobRepository {
  private readonly jobs = new Map<string, OcrExtractionJobRecord>();
  private readonly events: OcrCloudEvent[] = [];

  save(record: OcrExtractionJobRecord): OcrExtractionJobRecord {
    this.jobs.set(record.id, record);
    return record;
  }

  findByIdForTenant(jobId: string, tenantId: string): OcrExtractionJobRecord | undefined {
    const found = this.jobs.get(jobId);
    if (!found || found.tenantId !== tenantId) {
      return undefined;
    }
    return found;
  }

  findTenantOwner(jobId: string): string | undefined {
    const found = this.jobs.get(jobId);
    return found ? found.tenantId : undefined;
  }

  listByTenant(tenantId: string, limit?: number): readonly OcrExtractionJobRecord[] {
    const maxItems = normalizeLimit(limit, 100);
    const matching: OcrExtractionJobRecord[] = [];
    for (const record of this.jobs.values()) {
      if (record.tenantId === tenantId) {
        matching.push(record);
      }
    }
    return matching.toSorted(compareByCreatedDesc).slice(0, maxItems);
  }

  recordCloudEvent(event: OcrCloudEvent): void {
    this.events.push(event);
  }

  listCloudEventsByTenant(tenantId: string, limit?: number): readonly OcrCloudEvent[] {
    const maxItems = normalizeLimit(limit, 100);
    const matching = this.events.filter((ev) => ev.data.tenantId === tenantId);
    return matching.toSorted(compareEventsDesc).slice(0, maxItems);
  }

  clear(): void {
    this.jobs.clear();
    this.events.length = 0;
  }
}

export function createInMemoryOcrJobRepository(): InMemoryOcrJobRepository {
  return new InMemoryOcrJobRepository();
}
