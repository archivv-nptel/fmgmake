import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import { type PartitionPlanInput } from "./schemas";

export const F17_CLOUDEVENT_TYPE = "com.meridian.r22.postgres_object_store_partitioning_backup.v1";

export interface StoragePartitionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly tableName: string;
  readonly partitionKey: string;
  readonly hashBucket: number;
  readonly rangeWindow: string;
  readonly objectStoreUri: string;
  readonly backupChecksum: string;
  readonly estimatedRows: number;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface StoragePartitionRepository {
  upsert(
    data: Omit<StoragePartitionRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StoragePartitionRecord>;
  findById(tenantId: string, id: string): Promise<StoragePartitionRecord | null>;
  list(tenantId: string, status?: string, limit?: number): Promise<StoragePartitionRecord[]>;
  updateStatus(tenantId: string, id: string, status: string): Promise<StoragePartitionRecord | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

export class StoragePartitionError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionStoragePartitionService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: StoragePartitionRepository,
    private readonly masterSecret: string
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

  async planAndRegisterPartition(
    tenantId: string,
    input: PartitionPlanInput
  ): Promise<{ record: StoragePartitionRecord; cloudEvent: Record<string, unknown>; degraded: boolean }> {
    const degraded = this.isDegraded(tenantId);
    if (degraded) {
      throw new StoragePartitionError(
        503,
        "STORAGE_DEGRADED_READONLY",
        "Partition mutation and backup registration are paused while tenant storage is degraded"
      );
    }

    const tenantHashHex = await sha256Hex(`${tenantId}:${input.tableName}`);
    const hashBucket = Number.parseInt(tenantHashHex.slice(0, 8), 16) % input.bucketCount;
    const partitionKey = `p_${input.rangeWindow.replace("-", "_")}_b${String(hashBucket).padStart(3, "0")}`;
    const cleanPrefix = input.objectStorePrefix.replace(/\/+$/, "");
    const objectStoreUri = `${cleanPrefix}/${tenantId}/${input.tableName}/${partitionKey}.parquet.zst`;
    const signingKey = await derivePurposeKeyHex(this.masterSecret, "hmac-signing");
    const backupChecksum = await signHmacSha256(
      signingKey,
      `${tenantId}:${input.tableName}:${partitionKey}:${objectStoreUri}:${input.estimatedRows}`
    );
    const cloudEventId = `ce-f17-${backupChecksum.slice(0, 16)}`;

    const record = await this.repo.upsert({
      tenantId,
      tableName: input.tableName,
      partitionKey,
      hashBucket,
      rangeWindow: input.rangeWindow,
      objectStoreUri,
      backupChecksum,
      estimatedRows: input.estimatedRows,
      status: "active",
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:db-storage",
      type: F17_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.tableName}/${record.partitionKey}`,
      time: record.updatedAt.toISOString(),
      data: {
        tenantId,
        partitionId: record.id,
        partitionKey: record.partitionKey,
        hashBucket: record.hashBucket,
        objectStoreUri: record.objectStoreUri,
      },
    };

    return { record, cloudEvent, degraded };
  }

  async transitionStatus(
    tenantId: string,
    partitionId: string,
    status: "active" | "archived" | "restoring"
  ): Promise<StoragePartitionRecord> {
    const updated = await this.repo.updateStatus(tenantId, partitionId, status);
    if (!updated) {
      throw new StoragePartitionError(404, "PARTITION_NOT_FOUND", "Partition record not found for tenant");
    }
    return updated;
  }

  async listPartitions(
    tenantId: string,
    status?: string
  ): Promise<{ degraded: boolean; records: StoragePartitionRecord[] }> {
    const records = await this.repo.list(tenantId, status, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getPartitionById(tenantId: string, id: string): Promise<StoragePartitionRecord | null> {
    const record = await this.repo.findById(tenantId, id);
    if (!record || record.tenantId !== tenantId) {
      return null;
    }
    return record;
  }

  async deletePartition(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
