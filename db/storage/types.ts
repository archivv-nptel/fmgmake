export const STORAGE_FEATURE_ID = "R22-F17" as const;

export const STORAGE_TABLE_MODEL = "fmgmake_storage_partition_catalog_f17" as const;

export const STORAGE_CLOUDEVENT_TYPE =
  "com.meridian.r22.postgres_object_store_partitioning_backup.v1" as const;

export const STORAGE_OWNERSHIP = {
  tier: "Core-Unique",
  contract: "internal.core.v1",
  role: "CANONICAL-OWNER",
} as const;

export const SLA_TARGET_P95_MS = 90 as const;

export const SLA_REFERENCE_ROW_COUNT = 50_000_000 as const;

export const DEFAULT_TENANT_BUCKET_COUNT = 16 as const;

export type StorageTier = "hot" | "warm" | "cold" | "archived";

export type PartitionStatus = "active" | "compacting" | "readonly" | "archived" | "expired";

export type BackupMode = "full_snapshot" | "incremental_wal" | "pitr_checkpoint";

export type BackupStatus = "verified" | "pending" | "restoring" | "failed" | "expired";

export type SlaOperation = "partition_route" | "snapshot_backup" | "pitr_restore" | "compaction";

export type RetentionActionType = "keep_hot" | "tier_to_warm" | "tier_to_cold" | "compact" | "expire";

export type StorageCloudEventAction =
  | "partition.registered"
  | "partition.routed"
  | "backup.registered"
  | "restore.planned"
  | "retention.evaluated"
  | "sla.recorded"
  | "sla.breached";

export interface PartitionCatalogRecord {
  partitionId: string;
  idempotencyKey: string;
  organizationId: string;
  tableName: string;
  partitionName: string;
  tenantHashBucket: number;
  tenantBucketCount: number;
  rangeStartIso: string;
  rangeEndIso: string;
  storageTier: StorageTier;
  status: PartitionStatus;
  rowCount: number;
  sizeBytes: number;
  objectStorePrefix: string;
  checksum: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface RegisterPartitionInput {
  organizationId: string;
  idempotencyKey?: string;
  tableName: string;
  tenantBucketCount?: number;
  rangeStartIso: string;
  rangeEndIso: string;
  storageTier?: StorageTier;
  status?: PartitionStatus;
  rowCount?: number;
  sizeBytes?: number;
  objectStoreBucket?: string;
}

export interface RegisterPartitionResult {
  partition: PartitionCatalogRecord;
  created: boolean;
  event?: StorageCloudEvent;
}

export interface PartitionRoutingQuery {
  organizationId: string;
  tableName: string;
  rangeStartIso: string;
  rangeEndIso: string;
  includeArchived?: boolean;
}

export interface PartitionRoutingPlan {
  organizationId: string;
  tableName: string;
  tenantHashBucket: number;
  totalCandidatePartitions: number;
  selectedPartitions: PartitionCatalogRecord[];
  prunedPartitionIds: string[];
  pruningRatio: number;
  estimatedRowsToScan: number;
  planChecksum: string;
}

export interface BackupManifestRecord {
  backupId: string;
  idempotencyKey: string;
  organizationId: string;
  tableName: string;
  mode: BackupMode;
  status: BackupStatus;
  objectStoreUri: string;
  walLsnStart: string;
  walLsnEnd: string;
  pitrTimestampIso: string;
  partitionIds: string[];
  rowCount: number;
  sizeBytes: number;
  checksum: string;
  createdAtIso: string;
}

export interface RegisterBackupInput {
  organizationId: string;
  idempotencyKey?: string;
  tableName: string;
  mode: BackupMode;
  objectStoreBucket?: string;
  walLsnStart: string;
  walLsnEnd: string;
  pitrTimestampIso: string;
  partitionIds: string[];
  rowCount?: number;
  sizeBytes?: number;
}

export interface RegisterBackupResult {
  backup: BackupManifestRecord;
  created: boolean;
  event?: StorageCloudEvent;
}

export interface PointInTimeRestoreRequest {
  organizationId: string;
  tableName: string;
  targetTimestampIso: string;
}

export interface PointInTimeRestorePlan {
  restorePlanId: string;
  organizationId: string;
  tableName: string;
  targetTimestampIso: string;
  baseSnapshot: BackupManifestRecord;
  incrementalBackups: BackupManifestRecord[];
  restoreObjectUris: string[];
  estimatedRestoreBytes: number;
  manifestChecksum: string;
}

export interface RetentionCompactionPolicy {
  hotRetentionDays: number;
  warmRetentionDays: number;
  coldRetentionDays: number;
  compactionMinRows: number;
  compactionMaxBytes: number;
}

export interface RetentionPartitionRecommendation {
  partitionId: string;
  partitionName: string;
  currentTier: StorageTier;
  recommendedAction: RetentionActionType;
  ageDays: number;
  reason: string;
}

export interface RetentionEvaluationSummary {
  keepHot: number;
  tierToWarm: number;
  tierToCold: number;
  compact: number;
  expire: number;
}

export interface RetentionEvaluationResult {
  organizationId: string;
  evaluatedAtIso: string;
  policy: RetentionCompactionPolicy;
  recommendations: RetentionPartitionRecommendation[];
  summary: RetentionEvaluationSummary;
}

export interface SlaLatencySample {
  sampleId: string;
  organizationId: string;
  operation: SlaOperation;
  latencyMs: number;
  rowCount: number;
  recordedAtIso: string;
}

export interface RecordSlaLatencyInput {
  organizationId: string;
  operation: SlaOperation;
  latencyMs: number;
  rowCount: number;
  recordedAtIso?: string;
}

export interface SlaLatencyReport {
  organizationId: string;
  sampleCount: number;
  targetP95Ms: number;
  referenceRowCount: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxLatencyMs: number;
  maxRowCountObserved: number;
  atScaleSampleCount: number;
  atScaleP95Ms: number | null;
  withinSla: boolean;
  atScaleWithinSla: boolean;
}

export interface RecordSlaLatencyResult {
  sample: SlaLatencySample;
  report: SlaLatencyReport;
  event: StorageCloudEvent;
}

export interface StorageCloudEventData {
  featureId: typeof STORAGE_FEATURE_ID;
  tableModel: typeof STORAGE_TABLE_MODEL;
  ownership: typeof STORAGE_OWNERSHIP;
  organizationId: string;
  action: StorageCloudEventAction;
  checksum: string;
  payload: Record<string, unknown>;
}

export interface StorageCloudEvent {
  specversion: "1.0";
  id: string;
  source: string;
  type: typeof STORAGE_CLOUDEVENT_TYPE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: StorageCloudEventData;
}

export interface StorageCatalogSnapshot {
  featureId: typeof STORAGE_FEATURE_ID;
  tableModel: typeof STORAGE_TABLE_MODEL;
  ownership: typeof STORAGE_OWNERSHIP;
  organizationId: string;
  partitions: PartitionCatalogRecord[];
  backups: BackupManifestRecord[];
  slaReport: SlaLatencyReport;
  recentEvents: StorageCloudEvent[];
}
