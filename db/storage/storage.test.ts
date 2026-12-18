import { beforeEach, describe, expect, test } from "vitest";
import {
  SLA_REFERENCE_ROW_COUNT,
  SLA_TARGET_P95_MS,
  STORAGE_CLOUDEVENT_TYPE,
  STORAGE_FEATURE_ID,
  STORAGE_OWNERSHIP,
  STORAGE_TABLE_MODEL,
  StoragePartitionBackupService,
  StoragePartitionCatalogRepository,
  computeDeterministicChecksum,
  computeTenantHashBucket,
} from "./index";

describe("R22-F17 StoragePartitionBackupService", () => {
  let repository: StoragePartitionCatalogRepository;
  let service: StoragePartitionBackupService;

  beforeEach(() => {
    repository = new StoragePartitionCatalogRepository();
    service = new StoragePartitionBackupService(repository, () => new Date("2026-12-17T12:00:00.000Z"));
  });

  test("computes deterministic tenant hash buckets and key-order-independent checksums", () => {
    const bucketA = computeTenantHashBucket("org_alpha", 16);
    const bucketB = computeTenantHashBucket("org_alpha", 16);
    expect(bucketA).toBe(bucketB);
    expect(bucketA).toBeGreaterThanOrEqual(0);
    expect(bucketA).toBeLessThan(16);

    const checksum1 = computeDeterministicChecksum({
      organizationId: "org_alpha",
      rows: 1000,
      nested: { b: 2, a: 1 },
    });
    const checksum2 = computeDeterministicChecksum({
      nested: { a: 1, b: 2 },
      rows: 1000,
      organizationId: "org_alpha",
    });
    expect(checksum1).toBe(checksum2);
    expect(checksum1).toHaveLength(64);
  });

  test("registers a partition with canonical metadata and emits CloudEvent", () => {
    const result = service.registerPartition({
      organizationId: "org_meridian",
      tableName: "ledger_events",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-08T00:00:00.000Z",
      rowCount: 1_250_000,
      sizeBytes: 240_000_000,
    });

    expect(result.created).toBe(true);
    expect(result.partition.organizationId).toBe("org_meridian");
    expect(result.partition.tableName).toBe("ledger_events");
    expect(result.partition.checksum).toHaveLength(64);
    expect(result.partition.objectStorePrefix).toContain("org_meridian");
    expect(result.event?.type).toBe(STORAGE_CLOUDEVENT_TYPE);
    expect(result.event?.data.tableModel).toBe(STORAGE_TABLE_MODEL);
    expect(result.event?.data.featureId).toBe(STORAGE_FEATURE_ID);
    expect(result.event?.data.ownership).toEqual(STORAGE_OWNERSHIP);
    expect(result.event?.data.action).toBe("partition.registered");
  });

  test("enforces idempotent partition registration without duplicating catalog rows", () => {
    const first = service.registerPartition({
      organizationId: "org_meridian",
      idempotencyKey: "part-idem-001",
      tableName: "ledger_events",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-08T00:00:00.000Z",
      rowCount: 500_000,
    });
    const replay = service.registerPartition({
      organizationId: "org_meridian",
      idempotencyKey: "part-idem-001",
      tableName: "ledger_events",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-08T00:00:00.000Z",
      rowCount: 999_999,
    });

    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.partition.partitionId).toBe(first.partition.partitionId);
    expect(replay.partition.checksum).toBe(first.partition.checksum);
    expect(repository.listPartitions("org_meridian")).toHaveLength(1);
  });

  test("enforces strict organizationId tenant isolation across catalog snapshots", () => {
    service.registerPartition({
      organizationId: "org_one",
      tableName: "audit_logs",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-02T00:00:00.000Z",
      rowCount: 100_000,
    });
    service.registerPartition({
      organizationId: "org_two",
      tableName: "audit_logs",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-02T00:00:00.000Z",
      rowCount: 200_000,
    });

    const snapOne = service.getCatalogSnapshot("org_one");
    const snapTwo = service.getCatalogSnapshot("org_two");

    expect(snapOne.partitions).toHaveLength(1);
    expect(snapTwo.partitions).toHaveLength(1);
    expect(snapOne.partitions[0]?.organizationId).toBe("org_one");
    expect(snapTwo.partitions[0]?.organizationId).toBe("org_two");
    expect(snapOne.partitions[0]?.partitionId).not.toBe(snapTwo.partitions[0]?.partitionId);
  });

  test("plans partition routing and prunes non-overlapping time ranges accurately", () => {
    service.registerPartition({
      organizationId: "org_route",
      tableName: "telemetry",
      rangeStartIso: "2026-11-01T00:00:00.000Z",
      rangeEndIso: "2026-11-15T00:00:00.000Z",
      rowCount: 10_000_000,
    });
    const target = service.registerPartition({
      organizationId: "org_route",
      tableName: "telemetry",
      rangeStartIso: "2026-11-15T00:00:00.000Z",
      rangeEndIso: "2026-12-01T00:00:00.000Z",
      rowCount: 12_000_000,
    });
    service.registerPartition({
      organizationId: "org_route",
      tableName: "telemetry",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-15T00:00:00.000Z",
      rowCount: 8_000_000,
    });

    const plan = service.planPartitionRouting({
      organizationId: "org_route",
      tableName: "telemetry",
      rangeStartIso: "2026-11-20T00:00:00.000Z",
      rangeEndIso: "2026-11-25T00:00:00.000Z",
    });

    expect(plan.totalCandidatePartitions).toBe(3);
    expect(plan.selectedPartitions).toHaveLength(1);
    expect(plan.selectedPartitions[0]?.partitionId).toBe(target.partition.partitionId);
    expect(plan.prunedPartitionIds).toHaveLength(2);
    expect(plan.pruningRatio).toBeCloseTo(0.6667, 4);
    expect(plan.estimatedRowsToScan).toBe(12_000_000);
    expect(plan.planChecksum).toHaveLength(64);
  });

  test("excludes archived partitions during routing unless includeArchived is true", () => {
    service.registerPartition({
      organizationId: "org_arch",
      tableName: "orders",
      rangeStartIso: "2026-10-01T00:00:00.000Z",
      rangeEndIso: "2026-11-01T00:00:00.000Z",
      storageTier: "archived",
      status: "archived",
      rowCount: 4_000_000,
    });

    const withoutArchived = service.planPartitionRouting({
      organizationId: "org_arch",
      tableName: "orders",
      rangeStartIso: "2026-10-10T00:00:00.000Z",
      rangeEndIso: "2026-10-20T00:00:00.000Z",
    });
    expect(withoutArchived.selectedPartitions).toHaveLength(0);
    expect(withoutArchived.prunedPartitionIds).toHaveLength(1);

    const withArchived = service.planPartitionRouting({
      organizationId: "org_arch",
      tableName: "orders",
      rangeStartIso: "2026-10-10T00:00:00.000Z",
      rangeEndIso: "2026-10-20T00:00:00.000Z",
      includeArchived: true,
    });
    expect(withArchived.selectedPartitions).toHaveLength(1);
    expect(withArchived.prunedPartitionIds).toHaveLength(0);
  });

  test("registers object-store backup manifests idempotently with deterministic checksums", () => {
    const part = service.registerPartition({
      organizationId: "org_bkp",
      tableName: "billing",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-10T00:00:00.000Z",
      rowCount: 2_000_000,
      sizeBytes: 300_000_000,
    });

    const first = service.registerBackupManifest({
      organizationId: "org_bkp",
      idempotencyKey: "bkp-idem-1",
      tableName: "billing",
      mode: "full_snapshot",
      walLsnStart: "0/10000000",
      walLsnEnd: "0/1000F000",
      pitrTimestampIso: "2026-12-10T01:00:00.000Z",
      partitionIds: [part.partition.partitionId],
    });
    const replay = service.registerBackupManifest({
      organizationId: "org_bkp",
      idempotencyKey: "bkp-idem-1",
      tableName: "billing",
      mode: "full_snapshot",
      walLsnStart: "0/10000000",
      walLsnEnd: "0/1000F000",
      pitrTimestampIso: "2026-12-10T01:00:00.000Z",
      partitionIds: [part.partition.partitionId],
    });

    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(first.backup.backupId).toBe(replay.backup.backupId);
    expect(first.backup.rowCount).toBe(2_000_000);
    expect(first.backup.sizeBytes).toBe(300_000_000);
    expect(first.backup.checksum).toHaveLength(64);
    expect(first.event?.data.action).toBe("backup.registered");
  });

  test("rejects backup manifest registration referencing another tenant's partition", () => {
    const foreignPartition = service.registerPartition({
      organizationId: "org_foreign",
      tableName: "billing",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-10T00:00:00.000Z",
    });

    expect(() =>
      service.registerBackupManifest({
        organizationId: "org_attacker",
        tableName: "billing",
        mode: "full_snapshot",
        walLsnStart: "0/20000000",
        walLsnEnd: "0/2000A000",
        pitrTimestampIso: "2026-12-10T02:00:00.000Z",
        partitionIds: [foreignPartition.partition.partitionId],
      })
    ).toThrow(/not found for organization org_attacker/);
  });

  test("builds point-in-time restore plan from latest full snapshot and subsequent WAL backups", () => {
    const part = service.registerPartition({
      organizationId: "org_pitr",
      tableName: "ledger",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-17T00:00:00.000Z",
      rowCount: 5_000_000,
      sizeBytes: 500_000_000,
    });

    const baseSnap = service.registerBackupManifest({
      organizationId: "org_pitr",
      tableName: "ledger",
      mode: "full_snapshot",
      walLsnStart: "0/30000000",
      walLsnEnd: "0/30005000",
      pitrTimestampIso: "2026-12-15T00:00:00.000Z",
      partitionIds: [part.partition.partitionId],
      sizeBytes: 500_000_000,
    });
    const wal1 = service.registerBackupManifest({
      organizationId: "org_pitr",
      tableName: "ledger",
      mode: "incremental_wal",
      walLsnStart: "0/30005000",
      walLsnEnd: "0/30009000",
      pitrTimestampIso: "2026-12-15T06:00:00.000Z",
      partitionIds: [part.partition.partitionId],
      sizeBytes: 25_000_000,
    });
    const wal2 = service.registerBackupManifest({
      organizationId: "org_pitr",
      tableName: "ledger",
      mode: "pitr_checkpoint",
      walLsnStart: "0/30009000",
      walLsnEnd: "0/3000C000",
      pitrTimestampIso: "2026-12-15T12:00:00.000Z",
      partitionIds: [part.partition.partitionId],
      sizeBytes: 15_000_000,
    });
    service.registerBackupManifest({
      organizationId: "org_pitr",
      tableName: "ledger",
      mode: "incremental_wal",
      walLsnStart: "0/3000C000",
      walLsnEnd: "0/3000F000",
      pitrTimestampIso: "2026-12-16T00:00:00.000Z",
      partitionIds: [part.partition.partitionId],
      sizeBytes: 20_000_000,
    });

    const plan = service.planPointInTimeRestore({
      organizationId: "org_pitr",
      tableName: "ledger",
      targetTimestampIso: "2026-12-15T18:00:00.000Z",
    });

    expect(plan.baseSnapshot.backupId).toBe(baseSnap.backup.backupId);
    expect(plan.incrementalBackups).toHaveLength(2);
    expect(plan.incrementalBackups[0]?.backupId).toBe(wal1.backup.backupId);
    expect(plan.incrementalBackups[1]?.backupId).toBe(wal2.backup.backupId);
    expect(plan.restoreObjectUris).toHaveLength(3);
    expect(plan.estimatedRestoreBytes).toBe(540_000_000);
    expect(plan.manifestChecksum).toHaveLength(64);
  });

  test("throws when planning point-in-time restore with no base full snapshot", () => {
    const part = service.registerPartition({
      organizationId: "org_no_base",
      tableName: "ledger",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-17T00:00:00.000Z",
    });
    service.registerBackupManifest({
      organizationId: "org_no_base",
      tableName: "ledger",
      mode: "incremental_wal",
      walLsnStart: "0/40000000",
      walLsnEnd: "0/40001000",
      pitrTimestampIso: "2026-12-15T06:00:00.000Z",
      partitionIds: [part.partition.partitionId],
    });

    expect(() =>
      service.planPointInTimeRestore({
        organizationId: "org_no_base",
        tableName: "ledger",
        targetTimestampIso: "2026-12-15T12:00:00.000Z",
      })
    ).toThrow(/No verified full_snapshot available/);
  });

  test("evaluates retention and compaction policies across hot, compact, warm, cold, and expired partitions", () => {
    service.registerPartition({
      organizationId: "org_ret",
      tableName: "events",
      rangeStartIso: "2026-12-14T00:00:00.000Z",
      rangeEndIso: "2026-12-16T00:00:00.000Z",
      rowCount: 100_000,
      sizeBytes: 10_000_000,
    });
    service.registerPartition({
      organizationId: "org_ret",
      tableName: "events",
      rangeStartIso: "2026-12-13T00:00:00.000Z",
      rangeEndIso: "2026-12-15T00:00:00.000Z",
      rowCount: 750_000,
      sizeBytes: 50_000_000,
    });
    service.registerPartition({
      organizationId: "org_ret",
      tableName: "events",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-05T00:00:00.000Z",
      rowCount: 100_000,
    });
    service.registerPartition({
      organizationId: "org_ret",
      tableName: "events",
      rangeStartIso: "2026-10-20T00:00:00.000Z",
      rangeEndIso: "2026-11-01T00:00:00.000Z",
      rowCount: 100_000,
    });
    service.registerPartition({
      organizationId: "org_ret",
      tableName: "events",
      rangeStartIso: "2026-08-01T00:00:00.000Z",
      rangeEndIso: "2026-08-15T00:00:00.000Z",
      rowCount: 100_000,
    });

    const evaluation = service.evaluateRetentionAndCompaction(
      "org_ret",
      undefined,
      "2026-12-17T12:00:00.000Z"
    );

    expect(evaluation.recommendations).toHaveLength(5);
    expect(evaluation.summary).toEqual({
      keepHot: 1,
      compact: 1,
      tierToWarm: 1,
      tierToCold: 1,
      expire: 1,
    });
  });

  test("tracks SLA latencies and confirms < 90ms P95 compliance at 50M rows", () => {
    const latencies = [32, 41, 48, 52, 55, 60, 64, 71, 78, 84];
    for (const latencyMs of latencies) {
      service.recordSlaLatency({
        organizationId: "org_sla_ok",
        operation: "partition_route",
        latencyMs,
        rowCount: SLA_REFERENCE_ROW_COUNT,
      });
    }

    const report = service.getSlaLatencyReport("org_sla_ok");
    expect(report.sampleCount).toBe(10);
    expect(report.targetP95Ms).toBe(SLA_TARGET_P95_MS);
    expect(report.atScaleSampleCount).toBe(10);
    expect(report.p95Ms).toBe(84);
    expect(report.atScaleP95Ms).toBe(84);
    expect(report.withinSla).toBe(true);
    expect(report.atScaleWithinSla).toBe(true);
  });

  test("flags SLA breach and emits sla.breached CloudEvent when P95 >= 90ms at 50M rows", () => {
    service.recordSlaLatency({
      organizationId: "org_sla_bad",
      operation: "partition_route",
      latencyMs: 42,
      rowCount: SLA_REFERENCE_ROW_COUNT,
    });
    const breachResult = service.recordSlaLatency({
      organizationId: "org_sla_bad",
      operation: "partition_route",
      latencyMs: 112,
      rowCount: SLA_REFERENCE_ROW_COUNT,
    });

    expect(breachResult.report.withinSla).toBe(false);
    expect(breachResult.report.atScaleWithinSla).toBe(false);
    expect(breachResult.report.atScaleP95Ms).toBe(112);
    expect(breachResult.event.data.action).toBe("sla.breached");
  });

  test("validates inputs and rejects invalid time ranges, negative counts, and empty org IDs", () => {
    expect(() =>
      service.registerPartition({
        organizationId: "   ",
        tableName: "events",
        rangeStartIso: "2026-12-01T00:00:00.000Z",
        rangeEndIso: "2026-12-02T00:00:00.000Z",
      })
    ).toThrow(/organizationId/);

    expect(() =>
      service.registerPartition({
        organizationId: "org_valid",
        tableName: "events",
        rangeStartIso: "2026-12-05T00:00:00.000Z",
        rangeEndIso: "2026-12-02T00:00:00.000Z",
      })
    ).toThrow(/rangeEndIso/);

    expect(() =>
      service.recordSlaLatency({
        organizationId: "org_valid",
        operation: "partition_route",
        latencyMs: -5,
        rowCount: 100,
      })
    ).toThrow(/latencyMs/);
  });
});
