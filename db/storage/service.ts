import { StoragePartitionCatalogRepository } from "./repository";
import {
  type BackupManifestRecord,
  DEFAULT_TENANT_BUCKET_COUNT,
  type PartitionCatalogRecord,
  type PartitionRoutingPlan,
  type PartitionRoutingQuery,
  type PointInTimeRestorePlan,
  type PointInTimeRestoreRequest,
  type RecordSlaLatencyInput,
  type RecordSlaLatencyResult,
  type RegisterBackupInput,
  type RegisterBackupResult,
  type RegisterPartitionInput,
  type RegisterPartitionResult,
  type RetentionActionType,
  type RetentionCompactionPolicy,
  type RetentionEvaluationResult,
  type RetentionPartitionRecommendation,
  SLA_REFERENCE_ROW_COUNT,
  SLA_TARGET_P95_MS,
  STORAGE_CLOUDEVENT_TYPE,
  STORAGE_FEATURE_ID,
  STORAGE_OWNERSHIP,
  STORAGE_TABLE_MODEL,
  type SlaLatencyReport,
  type SlaLatencySample,
  type StorageCatalogSnapshot,
  type StorageCloudEvent,
  type StorageCloudEventAction,
} from "./types";

const DEFAULT_OBJECT_STORE_BUCKET = "meridian-r22-pg-object-store";
const CLOUDEVENT_SOURCE = "/api/v2/fmgmake/postgres-object-store-partitioning-backup";
const MS_PER_DAY = 86_400_000;

export const DEFAULT_RETENTION_COMPACTION_POLICY: RetentionCompactionPolicy = {
  hotRetentionDays: 7,
  warmRetentionDays: 30,
  coldRetentionDays: 90,
  compactionMinRows: 500_000,
  compactionMaxBytes: 512 * 1024 * 1024,
};

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, entryValue]) => entryValue !== undefined)
      .toSorted(([keyA], [keyB]) => keyA.localeCompare(keyB));
    const normalized: Record<string, unknown> = {};
    for (const [key, entryValue] of entries) {
      normalized[key] = canonicalizeValue(entryValue);
    }
    return normalized;
  }
  return value;
}

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function computeDeterministicChecksum(payload: unknown): string {
  const serialized = JSON.stringify(canonicalizeValue(payload));
  const seeds = [
    0x811c9dc5, 0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5,
  ];
  return seeds
    .map((seed, index) => {
      const mixed = fnv1a32(`${index}:${serialized}`, seed);
      return mixed.toString(16).padStart(8, "0");
    })
    .join("");
}

export function computeTenantHashBucket(
  organizationId: string,
  bucketCount: number = DEFAULT_TENANT_BUCKET_COUNT
): number {
  const normalizedOrg = assertNonEmpty(organizationId, "organizationId");
  if (!Number.isInteger(bucketCount) || bucketCount < 1) {
    throw new Error("tenantBucketCount must be a positive integer");
  }
  return fnv1a32(normalizedOrg) % bucketCount;
}

function assertNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${fieldName} is required and cannot be empty`);
  }
  return trimmed;
}

function parseIsoTimestamp(value: string, fieldName: string): number {
  const trimmed = assertNonEmpty(value, fieldName);
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    throw new Error(`${fieldName} must be a valid ISO-8601 timestamp`);
  }
  return parsed;
}

function assertNonNegativeInteger(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative integer`);
  }
  return value;
}

function assertNonNegativeNumber(value: number, fieldName: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative finite number`);
  }
  return value;
}

function sanitizeIdentifier(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const rank = Math.ceil((percentile / 100) * sortedValues.length);
  const index = Math.min(sortedValues.length - 1, Math.max(0, rank - 1));
  const value = sortedValues[index];
  return value === undefined ? 0 : Number(value.toFixed(2));
}

export class StoragePartitionBackupService {
  private readonly repository: StoragePartitionCatalogRepository;
  private readonly now: () => Date;

  public constructor(
    repository: StoragePartitionCatalogRepository = new StoragePartitionCatalogRepository(),
    now: () => Date = () => new Date()
  ) {
    this.repository = repository;
    this.now = now;
  }

  public getRepository(): StoragePartitionCatalogRepository {
    return this.repository;
  }

  public registerPartition(input: RegisterPartitionInput): RegisterPartitionResult {
    const organizationId = assertNonEmpty(input.organizationId, "organizationId");
    const tableName = assertNonEmpty(input.tableName, "tableName");
    const rangeStartMs = parseIsoTimestamp(input.rangeStartIso, "rangeStartIso");
    const rangeEndMs = parseIsoTimestamp(input.rangeEndIso, "rangeEndIso");
    if (rangeEndMs <= rangeStartMs) {
      throw new Error("rangeEndIso must be strictly greater than rangeStartIso");
    }

    const tenantBucketCount = input.tenantBucketCount ?? DEFAULT_TENANT_BUCKET_COUNT;
    const tenantHashBucket = computeTenantHashBucket(organizationId, tenantBucketCount);
    const rowCount = assertNonNegativeInteger(input.rowCount ?? 0, "rowCount");
    const sizeBytes = assertNonNegativeInteger(input.sizeBytes ?? 0, "sizeBytes");
    const storageTier = input.storageTier ?? "hot";
    const status = input.status ?? "active";
    const objectStoreBucket = assertNonEmpty(
      input.objectStoreBucket ?? DEFAULT_OBJECT_STORE_BUCKET,
      "objectStoreBucket"
    );

    const idempotencyKey =
      input.idempotencyKey !== undefined
        ? assertNonEmpty(input.idempotencyKey, "idempotencyKey")
        : `${organizationId}:${tableName}:b${tenantHashBucket}:${input.rangeStartIso}:${input.rangeEndIso}`;

    const existing = this.repository.findPartitionByIdempotencyKey(organizationId, idempotencyKey);
    if (existing) {
      return { partition: existing, created: false };
    }

    const startTag = input.rangeStartIso.slice(0, 10).replace(/-/g, "");
    const endTag = input.rangeEndIso.slice(0, 10).replace(/-/g, "");
    const partitionName = `${sanitizeIdentifier(tableName)}_b${tenantHashBucket}_${startTag}_${endTag}`;
    const objectStorePrefix = `s3://${objectStoreBucket}/${organizationId}/${sanitizeIdentifier(tableName)}/bucket_${tenantHashBucket}/${partitionName}/`;

    const checksumPayload = {
      tableModel: STORAGE_TABLE_MODEL,
      organizationId,
      tableName,
      partitionName,
      tenantHashBucket,
      tenantBucketCount,
      rangeStartIso: input.rangeStartIso,
      rangeEndIso: input.rangeEndIso,
      storageTier,
      status,
      rowCount,
      sizeBytes,
      objectStorePrefix,
    };
    const checksum = computeDeterministicChecksum(checksumPayload);
    const partitionId = `part_${checksum.slice(0, 16)}`;
    const timestampIso = this.now().toISOString();

    const record: PartitionCatalogRecord = {
      partitionId,
      idempotencyKey,
      organizationId,
      tableName,
      partitionName,
      tenantHashBucket,
      tenantBucketCount,
      rangeStartIso: input.rangeStartIso,
      rangeEndIso: input.rangeEndIso,
      storageTier,
      status,
      rowCount,
      sizeBytes,
      objectStorePrefix,
      checksum,
      createdAtIso: timestampIso,
      updatedAtIso: timestampIso,
    };

    const saved = this.repository.savePartition(record);
    const event = this.emitCloudEvent(
      organizationId,
      "partition.registered",
      `partition/${saved.partitionId}`,
      saved.checksum,
      {
        partitionId: saved.partitionId,
        partitionName: saved.partitionName,
        tableName: saved.tableName,
        tenantHashBucket: saved.tenantHashBucket,
        storageTier: saved.storageTier,
      }
    );

    return { partition: saved, created: true, event };
  }

  public planPartitionRouting(query: PartitionRoutingQuery): PartitionRoutingPlan {
    const organizationId = assertNonEmpty(query.organizationId, "organizationId");
    const tableName = assertNonEmpty(query.tableName, "tableName");
    const queryStartMs = parseIsoTimestamp(query.rangeStartIso, "rangeStartIso");
    const queryEndMs = parseIsoTimestamp(query.rangeEndIso, "rangeEndIso");
    if (queryEndMs < queryStartMs) {
      throw new Error("rangeEndIso must be greater than or equal to rangeStartIso");
    }

    const includeArchived = query.includeArchived ?? false;
    const candidates = this.repository.listPartitions(organizationId, tableName);
    const selectedPartitions: PartitionCatalogRecord[] = [];
    const prunedPartitionIds: string[] = [];

    for (const partition of candidates) {
      const expectedBucket = computeTenantHashBucket(organizationId, partition.tenantBucketCount);
      const bucketMatches = partition.tenantHashBucket === expectedBucket;
      const partStartMs = Date.parse(partition.rangeStartIso);
      const partEndMs = Date.parse(partition.rangeEndIso);
      const overlapsRange = partStartMs <= queryEndMs && partEndMs >= queryStartMs;
      const statusEligible =
        includeArchived || (partition.status !== "archived" && partition.status !== "expired");

      if (bucketMatches && overlapsRange && statusEligible) {
        selectedPartitions.push(partition);
      } else {
        prunedPartitionIds.push(partition.partitionId);
      }
    }

    const totalCandidatePartitions = candidates.length;
    const pruningRatio =
      totalCandidatePartitions === 0
        ? 0
        : Number((prunedPartitionIds.length / totalCandidatePartitions).toFixed(4));
    const estimatedRowsToScan = selectedPartitions.reduce((sum, part) => sum + part.rowCount, 0);
    const firstPartition = candidates[0];
    const bucketCount = firstPartition ? firstPartition.tenantBucketCount : DEFAULT_TENANT_BUCKET_COUNT;
    const tenantHashBucket = computeTenantHashBucket(organizationId, bucketCount);

    const planChecksum = computeDeterministicChecksum({
      organizationId,
      tableName,
      rangeStartIso: query.rangeStartIso,
      rangeEndIso: query.rangeEndIso,
      selectedPartitionIds: selectedPartitions.map((part) => part.partitionId),
      prunedPartitionIds,
    });

    const plan: PartitionRoutingPlan = {
      organizationId,
      tableName,
      tenantHashBucket,
      totalCandidatePartitions,
      selectedPartitions,
      prunedPartitionIds,
      pruningRatio,
      estimatedRowsToScan,
      planChecksum,
    };

    this.emitCloudEvent(organizationId, "partition.routed", `table/${tableName}`, planChecksum, {
      tableName,
      totalCandidatePartitions,
      selectedCount: selectedPartitions.length,
      prunedCount: prunedPartitionIds.length,
      pruningRatio,
    });

    return plan;
  }

  public registerBackupManifest(input: RegisterBackupInput): RegisterBackupResult {
    const organizationId = assertNonEmpty(input.organizationId, "organizationId");
    const tableName = assertNonEmpty(input.tableName, "tableName");
    const walLsnStart = assertNonEmpty(input.walLsnStart, "walLsnStart");
    const walLsnEnd = assertNonEmpty(input.walLsnEnd, "walLsnEnd");
    parseIsoTimestamp(input.pitrTimestampIso, "pitrTimestampIso");

    if (input.partitionIds.length === 0) {
      throw new Error("partitionIds must include at least one partition");
    }

    const uniquePartitionIds = Array.from(
      new Set(input.partitionIds.map((id) => assertNonEmpty(id, "partitionId")))
    ).toSorted();

    let aggregatedRows = 0;
    let aggregatedBytes = 0;
    for (const partitionId of uniquePartitionIds) {
      const partition = this.repository.getPartition(organizationId, partitionId);
      if (!partition || partition.tableName !== tableName) {
        throw new Error(
          `Partition ${partitionId} not found for organization ${organizationId} and table ${tableName}`
        );
      }
      aggregatedRows += partition.rowCount;
      aggregatedBytes += partition.sizeBytes;
    }

    const rowCount =
      input.rowCount !== undefined ? assertNonNegativeInteger(input.rowCount, "rowCount") : aggregatedRows;
    const sizeBytes =
      input.sizeBytes !== undefined
        ? assertNonNegativeInteger(input.sizeBytes, "sizeBytes")
        : aggregatedBytes;
    const objectStoreBucket = assertNonEmpty(
      input.objectStoreBucket ?? DEFAULT_OBJECT_STORE_BUCKET,
      "objectStoreBucket"
    );

    const idempotencyKey =
      input.idempotencyKey !== undefined
        ? assertNonEmpty(input.idempotencyKey, "idempotencyKey")
        : `${organizationId}:${tableName}:${input.mode}:${walLsnStart}:${walLsnEnd}:${input.pitrTimestampIso}`;

    const existing = this.repository.findBackupByIdempotencyKey(organizationId, idempotencyKey);
    if (existing) {
      return { backup: existing, created: false };
    }

    const checksumPayload = {
      tableModel: STORAGE_TABLE_MODEL,
      organizationId,
      tableName,
      mode: input.mode,
      walLsnStart,
      walLsnEnd,
      pitrTimestampIso: input.pitrTimestampIso,
      partitionIds: uniquePartitionIds,
      rowCount,
      sizeBytes,
    };
    const checksum = computeDeterministicChecksum(checksumPayload);
    const backupId = `bkp_${checksum.slice(0, 16)}`;
    const objectStoreUri = `s3://${objectStoreBucket}/${organizationId}/backups/${sanitizeIdentifier(tableName)}/${backupId}.manifest.json`;

    const record: BackupManifestRecord = {
      backupId,
      idempotencyKey,
      organizationId,
      tableName,
      mode: input.mode,
      status: "verified",
      objectStoreUri,
      walLsnStart,
      walLsnEnd,
      pitrTimestampIso: input.pitrTimestampIso,
      partitionIds: uniquePartitionIds,
      rowCount,
      sizeBytes,
      checksum,
      createdAtIso: this.now().toISOString(),
    };

    const saved = this.repository.saveBackup(record);
    const event = this.emitCloudEvent(
      organizationId,
      "backup.registered",
      `backup/${saved.backupId}`,
      saved.checksum,
      {
        backupId: saved.backupId,
        tableName: saved.tableName,
        mode: saved.mode,
        pitrTimestampIso: saved.pitrTimestampIso,
        partitionCount: saved.partitionIds.length,
      }
    );

    return { backup: saved, created: true, event };
  }

  public planPointInTimeRestore(request: PointInTimeRestoreRequest): PointInTimeRestorePlan {
    const organizationId = assertNonEmpty(request.organizationId, "organizationId");
    const tableName = assertNonEmpty(request.tableName, "tableName");
    const targetMs = parseIsoTimestamp(request.targetTimestampIso, "targetTimestampIso");

    const eligibleBackups = this.repository
      .listBackups(organizationId, tableName)
      .filter((backup) => backup.status === "verified" && Date.parse(backup.pitrTimestampIso) <= targetMs);

    let baseSnapshot: BackupManifestRecord | undefined;
    for (const backup of eligibleBackups) {
      if (backup.mode === "full_snapshot") {
        baseSnapshot = backup;
      }
    }

    if (!baseSnapshot) {
      throw new Error(
        `No verified full_snapshot available for organization ${organizationId} table ${tableName} at or before ${request.targetTimestampIso}`
      );
    }

    const baseMs = Date.parse(baseSnapshot.pitrTimestampIso);
    const incrementalBackups = eligibleBackups.filter(
      (backup) =>
        backup.backupId !== baseSnapshot.backupId &&
        backup.mode !== "full_snapshot" &&
        Date.parse(backup.pitrTimestampIso) >= baseMs
    );

    const restoreObjectUris = [
      baseSnapshot.objectStoreUri,
      ...incrementalBackups.map((backup) => backup.objectStoreUri),
    ];
    const estimatedRestoreBytes =
      baseSnapshot.sizeBytes + incrementalBackups.reduce((sum, backup) => sum + backup.sizeBytes, 0);

    const manifestChecksum = computeDeterministicChecksum({
      organizationId,
      tableName,
      targetTimestampIso: request.targetTimestampIso,
      baseSnapshotChecksum: baseSnapshot.checksum,
      incrementalChecksums: incrementalBackups.map((backup) => backup.checksum),
    });
    const restorePlanId = `pitr_${manifestChecksum.slice(0, 16)}`;

    const plan: PointInTimeRestorePlan = {
      restorePlanId,
      organizationId,
      tableName,
      targetTimestampIso: request.targetTimestampIso,
      baseSnapshot,
      incrementalBackups,
      restoreObjectUris,
      estimatedRestoreBytes,
      manifestChecksum,
    };

    this.emitCloudEvent(organizationId, "restore.planned", `restore/${restorePlanId}`, manifestChecksum, {
      restorePlanId,
      tableName,
      targetTimestampIso: request.targetTimestampIso,
      baseSnapshotId: baseSnapshot.backupId,
      incrementalCount: incrementalBackups.length,
    });

    return plan;
  }

  public evaluateRetentionAndCompaction(
    organizationId: string,
    policyOverrides?: Partial<RetentionCompactionPolicy>,
    evaluatedAtIso?: string
  ): RetentionEvaluationResult {
    const normalizedOrg = assertNonEmpty(organizationId, "organizationId");
    const effectiveIso = evaluatedAtIso ?? this.now().toISOString();
    const evaluatedMs = parseIsoTimestamp(effectiveIso, "evaluatedAtIso");

    const policy: RetentionCompactionPolicy = {
      ...DEFAULT_RETENTION_COMPACTION_POLICY,
      ...policyOverrides,
    };
    assertNonNegativeInteger(policy.hotRetentionDays, "hotRetentionDays");
    assertNonNegativeInteger(policy.warmRetentionDays, "warmRetentionDays");
    assertNonNegativeInteger(policy.coldRetentionDays, "coldRetentionDays");
    assertNonNegativeInteger(policy.compactionMinRows, "compactionMinRows");
    assertNonNegativeInteger(policy.compactionMaxBytes, "compactionMaxBytes");

    const partitions = this.repository.listPartitions(normalizedOrg);
    const recommendations: RetentionPartitionRecommendation[] = [];
    const summary = {
      keepHot: 0,
      tierToWarm: 0,
      tierToCold: 0,
      compact: 0,
      expire: 0,
    };

    for (const partition of partitions) {
      const rangeEndMs = Date.parse(partition.rangeEndIso);
      const ageDays = Math.max(0, Math.floor((evaluatedMs - rangeEndMs) / MS_PER_DAY));
      let recommendedAction: RetentionActionType = "keep_hot";
      let reason = "Within hot retention window and compaction thresholds";

      if (ageDays >= policy.coldRetentionDays) {
        recommendedAction = "expire";
        reason = `Age ${ageDays}d reached cold retention limit (${policy.coldRetentionDays}d)`;
        summary.expire += 1;
      } else if (ageDays >= policy.warmRetentionDays) {
        recommendedAction = "tier_to_cold";
        reason = `Age ${ageDays}d reached warm retention limit (${policy.warmRetentionDays}d)`;
        summary.tierToCold += 1;
      } else if (ageDays >= policy.hotRetentionDays) {
        recommendedAction = "tier_to_warm";
        reason = `Age ${ageDays}d reached hot retention limit (${policy.hotRetentionDays}d)`;
        summary.tierToWarm += 1;
      } else if (
        partition.rowCount >= policy.compactionMinRows ||
        partition.sizeBytes >= policy.compactionMaxBytes
      ) {
        recommendedAction = "compact";
        reason = `Partition exceeds compaction threshold (rows=${partition.rowCount}, bytes=${partition.sizeBytes})`;
        summary.compact += 1;
      } else {
        summary.keepHot += 1;
      }

      recommendations.push({
        partitionId: partition.partitionId,
        partitionName: partition.partitionName,
        currentTier: partition.storageTier,
        recommendedAction,
        ageDays,
        reason,
      });
    }

    const result: RetentionEvaluationResult = {
      organizationId: normalizedOrg,
      evaluatedAtIso: effectiveIso,
      policy,
      recommendations,
      summary,
    };

    const checksum = computeDeterministicChecksum(result);
    this.emitCloudEvent(normalizedOrg, "retention.evaluated", `retention/${normalizedOrg}`, checksum, {
      evaluatedAtIso: effectiveIso,
      partitionCount: recommendations.length,
      summary,
    });

    return result;
  }

  public recordSlaLatency(input: RecordSlaLatencyInput): RecordSlaLatencyResult {
    const organizationId = assertNonEmpty(input.organizationId, "organizationId");
    const latencyMs = assertNonNegativeNumber(input.latencyMs, "latencyMs");
    const rowCount = assertNonNegativeInteger(input.rowCount, "rowCount");
    const recordedAtIso = input.recordedAtIso ?? this.now().toISOString();
    parseIsoTimestamp(recordedAtIso, "recordedAtIso");

    const checksum = computeDeterministicChecksum({
      organizationId,
      operation: input.operation,
      latencyMs,
      rowCount,
      recordedAtIso,
    });

    const sample: SlaLatencySample = {
      sampleId: `sla_${checksum.slice(0, 16)}`,
      organizationId,
      operation: input.operation,
      latencyMs,
      rowCount,
      recordedAtIso,
    };

    const savedSample = this.repository.appendSlaSample(sample);
    const report = this.getSlaLatencyReport(organizationId);
    const isBreach = !report.withinSla || !report.atScaleWithinSla || latencyMs >= SLA_TARGET_P95_MS;
    const action: StorageCloudEventAction = isBreach ? "sla.breached" : "sla.recorded";

    const event = this.emitCloudEvent(organizationId, action, `sla/${savedSample.sampleId}`, checksum, {
      operation: savedSample.operation,
      latencyMs: savedSample.latencyMs,
      rowCount: savedSample.rowCount,
      p95Ms: report.p95Ms,
      atScaleP95Ms: report.atScaleP95Ms,
      withinSla: report.withinSla,
      atScaleWithinSla: report.atScaleWithinSla,
    });

    return { sample: savedSample, report, event };
  }

  public getSlaLatencyReport(organizationId: string): SlaLatencyReport {
    const normalizedOrg = assertNonEmpty(organizationId, "organizationId");
    const samples = this.repository.listSlaSamples(normalizedOrg);
    const latencies = samples.map((sample) => sample.latencyMs).toSorted((a, b) => a - b);
    const atScaleLatencies = samples
      .filter((sample) => sample.rowCount >= SLA_REFERENCE_ROW_COUNT)
      .map((sample) => sample.latencyMs)
      .toSorted((a, b) => a - b);

    const p50Ms = computePercentile(latencies, 50);
    const p95Ms = computePercentile(latencies, 95);
    const p99Ms = computePercentile(latencies, 99);
    const maxLatencyMs = latencies.length === 0 ? 0 : (latencies[latencies.length - 1] ?? 0);
    const maxRowCountObserved = samples.reduce(
      (maxRows, sample) => (sample.rowCount > maxRows ? sample.rowCount : maxRows),
      0
    );
    const atScaleP95Ms = atScaleLatencies.length === 0 ? null : computePercentile(atScaleLatencies, 95);

    return {
      organizationId: normalizedOrg,
      sampleCount: samples.length,
      targetP95Ms: SLA_TARGET_P95_MS,
      referenceRowCount: SLA_REFERENCE_ROW_COUNT,
      p50Ms,
      p95Ms,
      p99Ms,
      maxLatencyMs,
      maxRowCountObserved,
      atScaleSampleCount: atScaleLatencies.length,
      atScaleP95Ms,
      withinSla: samples.length === 0 || p95Ms < SLA_TARGET_P95_MS,
      atScaleWithinSla: atScaleP95Ms === null || atScaleP95Ms < SLA_TARGET_P95_MS,
    };
  }

  public getCatalogSnapshot(organizationId: string): StorageCatalogSnapshot {
    const normalizedOrg = assertNonEmpty(organizationId, "organizationId");
    return {
      featureId: STORAGE_FEATURE_ID,
      tableModel: STORAGE_TABLE_MODEL,
      ownership: STORAGE_OWNERSHIP,
      organizationId: normalizedOrg,
      partitions: this.repository.listPartitions(normalizedOrg),
      backups: this.repository.listBackups(normalizedOrg),
      slaReport: this.getSlaLatencyReport(normalizedOrg),
      recentEvents: this.repository.listEvents(normalizedOrg),
    };
  }

  private emitCloudEvent(
    organizationId: string,
    action: StorageCloudEventAction,
    subject: string,
    checksum: string,
    payload: Record<string, unknown>
  ): StorageCloudEvent {
    const time = this.now().toISOString();
    const idSeed = computeDeterministicChecksum({
      organizationId,
      action,
      subject,
      checksum,
      time,
    });
    const event: StorageCloudEvent = {
      specversion: "1.0",
      id: `evt_${idSeed.slice(0, 20)}`,
      source: CLOUDEVENT_SOURCE,
      type: STORAGE_CLOUDEVENT_TYPE,
      subject,
      time,
      datacontenttype: "application/json",
      data: {
        featureId: STORAGE_FEATURE_ID,
        tableModel: STORAGE_TABLE_MODEL,
        ownership: STORAGE_OWNERSHIP,
        organizationId,
        action,
        checksum,
        payload,
      },
    };
    return this.repository.appendEvent(event);
  }
}
