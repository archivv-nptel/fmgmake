import { type ListBenchmarkRunsOptions, PERF_BENCHMARK_TABLE, type PerfBenchmarkRunRecord } from "./types";

export interface PerfBenchmarkRepository {
  readonly tableName: typeof PERF_BENCHMARK_TABLE;
  insert(record: PerfBenchmarkRunRecord): PerfBenchmarkRunRecord;
  findById(organizationId: string, id: string): PerfBenchmarkRunRecord | undefined;
  listByOrganization(organizationId: string, options?: ListBenchmarkRunsOptions): PerfBenchmarkRunRecord[];
  getLatestByOrganization(organizationId: string, endpoint?: string): PerfBenchmarkRunRecord | undefined;
  countByOrganization(organizationId: string): number;
  clear(organizationId?: string): void;
}

function assertValidOrganizationId(organizationId: string): string {
  const trimmed = organizationId.trim();
  if (trimmed.length === 0) {
    throw new Error("organizationId is required for tenant-scoped perf records");
  }
  return trimmed;
}

export class InMemoryPerfBenchmarkRepository implements PerfBenchmarkRepository {
  public readonly tableName = PERF_BENCHMARK_TABLE;
  private readonly recordsByOrg = new Map<string, Map<string, PerfBenchmarkRunRecord>>();

  public insert(record: PerfBenchmarkRunRecord): PerfBenchmarkRunRecord {
    const orgId = assertValidOrganizationId(record.organizationId);
    const tableName: string = record.tableName;
    if (tableName !== PERF_BENCHMARK_TABLE) {
      throw new Error(`Unexpected tableName "${tableName}"; expected "${PERF_BENCHMARK_TABLE}"`);
    }

    let orgStore = this.recordsByOrg.get(orgId);
    if (orgStore === undefined) {
      orgStore = new Map<string, PerfBenchmarkRunRecord>();
      this.recordsByOrg.set(orgId, orgStore);
    }

    orgStore.set(record.id, record);
    return record;
  }

  public findById(organizationId: string, id: string): PerfBenchmarkRunRecord | undefined {
    const orgId = assertValidOrganizationId(organizationId);
    const orgStore = this.recordsByOrg.get(orgId);
    if (orgStore === undefined) {
      return undefined;
    }

    const found = orgStore.get(id);
    if (found === undefined || found.organizationId !== orgId) {
      return undefined;
    }
    return found;
  }

  public listByOrganization(
    organizationId: string,
    options?: ListBenchmarkRunsOptions
  ): PerfBenchmarkRunRecord[] {
    const orgId = assertValidOrganizationId(organizationId);
    const orgStore = this.recordsByOrg.get(orgId);
    if (orgStore === undefined) {
      return [];
    }

    const endpointFilter = options?.endpoint?.trim();
    const records: PerfBenchmarkRunRecord[] = [];
    for (const record of orgStore.values()) {
      if (endpointFilter !== undefined && endpointFilter.length > 0 && record.endpoint !== endpointFilter) {
        continue;
      }
      records.push(record);
    }

    records.reverse();

    if (options?.limit !== undefined) {
      const safeLimit = Math.max(0, Math.floor(options.limit));
      return records.slice(0, safeLimit);
    }

    return records;
  }

  public getLatestByOrganization(
    organizationId: string,
    endpoint?: string
  ): PerfBenchmarkRunRecord | undefined {
    const list = this.listByOrganization(organizationId, {
      endpoint,
      limit: 1,
    });
    return list[0];
  }

  public countByOrganization(organizationId: string): number {
    const orgId = assertValidOrganizationId(organizationId);
    return this.recordsByOrg.get(orgId)?.size ?? 0;
  }

  public clear(organizationId?: string): void {
    if (organizationId === undefined) {
      this.recordsByOrg.clear();
      return;
    }
    const orgId = assertValidOrganizationId(organizationId);
    this.recordsByOrg.delete(orgId);
  }
}
