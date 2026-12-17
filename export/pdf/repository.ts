import {
  type DocumentExportJobRecord,
  EXPORT_JOBS_TABLE,
  IdempotencyConflictError,
  TenantIsolationError,
} from "./types";

function makeIdempotencyCompositeKey(tenantId: string, idempotencyKey: string): string {
  return `${tenantId}::${idempotencyKey}`;
}

export interface DocumentExportJobRepository {
  readonly tableName: typeof EXPORT_JOBS_TABLE;
  findByIdempotencyKey: (
    tenantId: string,
    idempotencyKey: string,
    requestDigest: string
  ) => DocumentExportJobRecord | undefined;
  save: (record: DocumentExportJobRecord) => DocumentExportJobRecord;
  findByIdForTenant: (tenantId: string, jobId: string) => DocumentExportJobRecord | undefined;
  listByTenant: (tenantId: string) => DocumentExportJobRecord[];
  countByTenant: (tenantId: string) => number;
  clear: () => void;
}

export class InMemoryDocumentExportJobRepository implements DocumentExportJobRepository {
  readonly tableName: typeof EXPORT_JOBS_TABLE = EXPORT_JOBS_TABLE;
  private readonly jobsById = new Map<string, DocumentExportJobRecord>();
  private readonly idByTenantIdempotency = new Map<string, string>();

  findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
    requestDigest: string
  ): DocumentExportJobRecord | undefined {
    const compositeKey = makeIdempotencyCompositeKey(tenantId, idempotencyKey);
    const existingId = this.idByTenantIdempotency.get(compositeKey);
    if (existingId === undefined) {
      return undefined;
    }

    const existing = this.jobsById.get(existingId);
    if (existing === undefined) {
      return undefined;
    }

    if (existing.requestDigest !== requestDigest) {
      throw new IdempotencyConflictError(
        `Idempotency key "${idempotencyKey}" already used with a different payload digest`
      );
    }

    return existing;
  }

  save(record: DocumentExportJobRecord): DocumentExportJobRecord {
    const compositeKey = makeIdempotencyCompositeKey(record.tenantId, record.idempotencyKey);
    const existingId = this.idByTenantIdempotency.get(compositeKey);

    if (existingId !== undefined && existingId !== record.id) {
      const existing = this.jobsById.get(existingId);
      if (existing !== undefined && existing.requestDigest !== record.requestDigest) {
        throw new IdempotencyConflictError(
          `Idempotency key "${record.idempotencyKey}" conflicts with existing job "${existingId}"`
        );
      }
    }

    this.jobsById.set(record.id, record);
    this.idByTenantIdempotency.set(compositeKey, record.id);
    return record;
  }

  findByIdForTenant(tenantId: string, jobId: string): DocumentExportJobRecord | undefined {
    const record = this.jobsById.get(jobId);
    if (record === undefined) {
      return undefined;
    }

    if (record.tenantId !== tenantId) {
      throw new TenantIsolationError(`[SES-1] Cross-tenant access denied for job "${jobId}"`);
    }

    return record;
  }

  listByTenant(tenantId: string): DocumentExportJobRecord[] {
    const matching: DocumentExportJobRecord[] = [];
    for (const record of this.jobsById.values()) {
      if (record.tenantId === tenantId) {
        matching.push(record);
      }
    }

    return matching.toSorted((left, right) => {
      if (left.createdAtIso !== right.createdAtIso) {
        return right.createdAtIso.localeCompare(left.createdAtIso);
      }
      return left.id.localeCompare(right.id);
    });
  }

  countByTenant(tenantId: string): number {
    let count = 0;
    for (const record of this.jobsById.values()) {
      if (record.tenantId === tenantId) {
        count += 1;
      }
    }
    return count;
  }

  clear(): void {
    this.jobsById.clear();
    this.idByTenantIdempotency.clear();
  }
}
