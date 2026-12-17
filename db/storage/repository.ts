import {
  type BackupManifestRecord,
  type PartitionCatalogRecord,
  STORAGE_TABLE_MODEL,
  type SlaLatencySample,
  type StorageCloudEvent,
} from "./types";

function clonePartition(record: PartitionCatalogRecord): PartitionCatalogRecord {
  return { ...record };
}

function cloneBackup(record: BackupManifestRecord): BackupManifestRecord {
  return {
    ...record,
    partitionIds: [...record.partitionIds],
  };
}

function cloneSlaSample(sample: SlaLatencySample): SlaLatencySample {
  return { ...sample };
}

function cloneEvent(event: StorageCloudEvent): StorageCloudEvent {
  return {
    ...event,
    data: {
      ...event.data,
      payload: { ...event.data.payload },
    },
  };
}

function idempotencyCompositeKey(organizationId: string, idempotencyKey: string): string {
  return `${organizationId}::${idempotencyKey}`;
}

export class StoragePartitionCatalogRepository {
  public readonly tableModel = STORAGE_TABLE_MODEL;

  private readonly partitionsByOrg = new Map<string, Map<string, PartitionCatalogRecord>>();
  private readonly partitionIdByIdempotency = new Map<string, string>();
  private readonly backupsByOrg = new Map<string, Map<string, BackupManifestRecord>>();
  private readonly backupIdByIdempotency = new Map<string, string>();
  private readonly slaSamplesByOrg = new Map<string, SlaLatencySample[]>();
  private readonly eventsByOrg = new Map<string, StorageCloudEvent[]>();

  public findPartitionByIdempotencyKey(
    organizationId: string,
    idempotencyKey: string
  ): PartitionCatalogRecord | undefined {
    const partitionId = this.partitionIdByIdempotency.get(
      idempotencyCompositeKey(organizationId, idempotencyKey)
    );
    if (!partitionId) {
      return undefined;
    }
    return this.getPartition(organizationId, partitionId);
  }

  public savePartition(record: PartitionCatalogRecord): PartitionCatalogRecord {
    let orgPartitions = this.partitionsByOrg.get(record.organizationId);
    if (!orgPartitions) {
      orgPartitions = new Map<string, PartitionCatalogRecord>();
      this.partitionsByOrg.set(record.organizationId, orgPartitions);
    }
    const stored = clonePartition(record);
    orgPartitions.set(stored.partitionId, stored);
    this.partitionIdByIdempotency.set(
      idempotencyCompositeKey(stored.organizationId, stored.idempotencyKey),
      stored.partitionId
    );
    return clonePartition(stored);
  }

  public getPartition(organizationId: string, partitionId: string): PartitionCatalogRecord | undefined {
    const record = this.partitionsByOrg.get(organizationId)?.get(partitionId);
    return record ? clonePartition(record) : undefined;
  }

  public listPartitions(organizationId: string, tableName?: string): PartitionCatalogRecord[] {
    const orgPartitions = this.partitionsByOrg.get(organizationId);
    if (!orgPartitions) {
      return [];
    }
    const results: PartitionCatalogRecord[] = [];
    for (const record of orgPartitions.values()) {
      if (tableName === undefined || record.tableName === tableName) {
        results.push(clonePartition(record));
      }
    }
    results.sort((a, b) => a.rangeStartIso.localeCompare(b.rangeStartIso));
    return results;
  }

  public findBackupByIdempotencyKey(
    organizationId: string,
    idempotencyKey: string
  ): BackupManifestRecord | undefined {
    const backupId = this.backupIdByIdempotency.get(idempotencyCompositeKey(organizationId, idempotencyKey));
    if (!backupId) {
      return undefined;
    }
    const record = this.backupsByOrg.get(organizationId)?.get(backupId);
    return record ? cloneBackup(record) : undefined;
  }

  public saveBackup(record: BackupManifestRecord): BackupManifestRecord {
    let orgBackups = this.backupsByOrg.get(record.organizationId);
    if (!orgBackups) {
      orgBackups = new Map<string, BackupManifestRecord>();
      this.backupsByOrg.set(record.organizationId, orgBackups);
    }
    const stored = cloneBackup(record);
    orgBackups.set(stored.backupId, stored);
    this.backupIdByIdempotency.set(
      idempotencyCompositeKey(stored.organizationId, stored.idempotencyKey),
      stored.backupId
    );
    return cloneBackup(stored);
  }

  public listBackups(organizationId: string, tableName?: string): BackupManifestRecord[] {
    const orgBackups = this.backupsByOrg.get(organizationId);
    if (!orgBackups) {
      return [];
    }
    const results: BackupManifestRecord[] = [];
    for (const record of orgBackups.values()) {
      if (tableName === undefined || record.tableName === tableName) {
        results.push(cloneBackup(record));
      }
    }
    results.sort((a, b) => a.pitrTimestampIso.localeCompare(b.pitrTimestampIso));
    return results;
  }

  public appendSlaSample(sample: SlaLatencySample): SlaLatencySample {
    let orgSamples = this.slaSamplesByOrg.get(sample.organizationId);
    if (!orgSamples) {
      orgSamples = [];
      this.slaSamplesByOrg.set(sample.organizationId, orgSamples);
    }
    const stored = cloneSlaSample(sample);
    orgSamples.push(stored);
    return cloneSlaSample(stored);
  }

  public listSlaSamples(organizationId: string): SlaLatencySample[] {
    const orgSamples = this.slaSamplesByOrg.get(organizationId);
    if (!orgSamples) {
      return [];
    }
    return orgSamples.map(cloneSlaSample);
  }

  public appendEvent(event: StorageCloudEvent): StorageCloudEvent {
    const organizationId = event.data.organizationId;
    let orgEvents = this.eventsByOrg.get(organizationId);
    if (!orgEvents) {
      orgEvents = [];
      this.eventsByOrg.set(organizationId, orgEvents);
    }
    const stored = cloneEvent(event);
    orgEvents.push(stored);
    return cloneEvent(stored);
  }

  public listEvents(organizationId: string, limit = 50): StorageCloudEvent[] {
    const orgEvents = this.eventsByOrg.get(organizationId);
    if (!orgEvents) {
      return [];
    }
    const sliceStart = Math.max(0, orgEvents.length - limit);
    return orgEvents.slice(sliceStart).map(cloneEvent);
  }

  public clear(): void {
    this.partitionsByOrg.clear();
    this.partitionIdByIdempotency.clear();
    this.backupsByOrg.clear();
    this.backupIdByIdempotency.clear();
    this.slaSamplesByOrg.clear();
    this.eventsByOrg.clear();
  }
}
