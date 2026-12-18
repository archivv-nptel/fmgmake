import { beforeEach, describe, expect, test } from "vitest";
import {
  SLA_REFERENCE_ROW_COUNT,
  STORAGE_FEATURE_ID,
  STORAGE_TABLE_MODEL,
} from "../../../../../../../db/storage/index";
import { resetStorageServiceForTests } from "./handlers";
import { GET, POST } from "./route";

const ROUTE_BASE_URL = "https://meridian.local/api/v2/fmgmake/postgres-object-store-partitioning-backup";

function makeJsonPost(body: unknown, headers?: Record<string, string>): Request {
  return new Request(ROUTE_BASE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("API /api/v2/fmgmake/postgres-object-store-partitioning-backup", () => {
  beforeEach(() => {
    resetStorageServiceForTests();
  });

  test("GET returns 400 when organizationId is missing", async () => {
    const response = await GET(new Request(ROUTE_BASE_URL));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; featureId: string };
    expect(body.featureId).toBe(STORAGE_FEATURE_ID);
    expect(body.error).toContain("organizationId");
  });

  test("GET returns tenant-scoped catalog snapshot with canonical metadata", async () => {
    const response = await GET(new Request(`${ROUTE_BASE_URL}?organizationId=org_api_1`));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      featureId: string;
      tableModel: string;
      organizationId: string;
      partitions: unknown[];
      backups: unknown[];
    };
    expect(body.featureId).toBe(STORAGE_FEATURE_ID);
    expect(body.tableModel).toBe(STORAGE_TABLE_MODEL);
    expect(body.organizationId).toBe("org_api_1");
    expect(body.partitions).toHaveLength(0);
    expect(body.backups).toHaveLength(0);
  });

  test("POST register_partition creates partition (201) and is idempotent on replay (200)", async () => {
    const payload = {
      action: "register_partition",
      organizationId: "org_api_2",
      idempotencyKey: "api-part-1",
      tableName: "events",
      rangeStartIso: "2026-12-01T00:00:00.000Z",
      rangeEndIso: "2026-12-08T00:00:00.000Z",
      rowCount: 1_000_000,
      sizeBytes: 120_000_000,
    };

    const firstRes = await POST(makeJsonPost(payload));
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      created: boolean;
      partition: { partitionId: string; checksum: string };
    };
    expect(firstBody.created).toBe(true);
    expect(firstBody.partition.checksum).toHaveLength(64);

    const replayRes = await POST(makeJsonPost(payload));
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      created: boolean;
      partition: { partitionId: string };
    };
    expect(replayBody.created).toBe(false);
    expect(replayBody.partition.partitionId).toBe(firstBody.partition.partitionId);
  });

  test("POST plan_routing selects matching partitions and prunes out-of-range partitions", async () => {
    await POST(
      makeJsonPost({
        action: "register_partition",
        organizationId: "org_api_route",
        tableName: "metrics",
        rangeStartIso: "2026-11-01T00:00:00.000Z",
        rangeEndIso: "2026-11-15T00:00:00.000Z",
        rowCount: 2_000_000,
      })
    );
    await POST(
      makeJsonPost({
        action: "register_partition",
        organizationId: "org_api_route",
        tableName: "metrics",
        rangeStartIso: "2026-12-01T00:00:00.000Z",
        rangeEndIso: "2026-12-15T00:00:00.000Z",
        rowCount: 3_000_000,
      })
    );

    const routeRes = await POST(
      makeJsonPost({
        action: "plan_routing",
        organizationId: "org_api_route",
        tableName: "metrics",
        rangeStartIso: "2026-12-02T00:00:00.000Z",
        rangeEndIso: "2026-12-05T00:00:00.000Z",
      })
    );
    expect(routeRes.status).toBe(200);
    const body = (await routeRes.json()) as {
      plan: {
        selectedPartitions: unknown[];
        prunedPartitionIds: string[];
        estimatedRowsToScan: number;
      };
    };
    expect(body.plan.selectedPartitions).toHaveLength(1);
    expect(body.plan.prunedPartitionIds).toHaveLength(1);
    expect(body.plan.estimatedRowsToScan).toBe(3_000_000);
  });

  test("POST register_backup and plan_restore build a deterministic PITR restore manifest", async () => {
    const partRes = await POST(
      makeJsonPost({
        action: "register_partition",
        organizationId: "org_api_pitr",
        tableName: "accounts",
        rangeStartIso: "2026-12-01T00:00:00.000Z",
        rangeEndIso: "2026-12-17T00:00:00.000Z",
        rowCount: 500_000,
        sizeBytes: 64_000_000,
      })
    );
    const partBody = (await partRes.json()) as {
      partition: { partitionId: string };
    };

    const snapRes = await POST(
      makeJsonPost({
        action: "register_backup",
        organizationId: "org_api_pitr",
        tableName: "accounts",
        mode: "full_snapshot",
        walLsnStart: "0/50000000",
        walLsnEnd: "0/50004000",
        pitrTimestampIso: "2026-12-16T00:00:00.000Z",
        partitionIds: [partBody.partition.partitionId],
      })
    );
    expect(snapRes.status).toBe(201);

    const walRes = await POST(
      makeJsonPost({
        action: "register_backup",
        organizationId: "org_api_pitr",
        tableName: "accounts",
        mode: "incremental_wal",
        walLsnStart: "0/50004000",
        walLsnEnd: "0/50008000",
        pitrTimestampIso: "2026-12-16T08:00:00.000Z",
        partitionIds: [partBody.partition.partitionId],
        sizeBytes: 8_000_000,
      })
    );
    expect(walRes.status).toBe(201);

    const restoreRes = await POST(
      makeJsonPost({
        action: "plan_restore",
        organizationId: "org_api_pitr",
        tableName: "accounts",
        targetTimestampIso: "2026-12-16T12:00:00.000Z",
      })
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as {
      plan: {
        restoreObjectUris: string[];
        estimatedRestoreBytes: number;
        manifestChecksum: string;
      };
    };
    expect(restoreBody.plan.restoreObjectUris).toHaveLength(2);
    expect(restoreBody.plan.estimatedRestoreBytes).toBe(72_000_000);
    expect(restoreBody.plan.manifestChecksum).toHaveLength(64);
  });

  test("POST record_sla and GET action=sla verify < 90ms P95 at 50M rows", async () => {
    const postRes = await POST(
      makeJsonPost({
        action: "record_sla",
        organizationId: "org_api_sla",
        operation: "partition_route",
        latencyMs: 58.4,
        rowCount: SLA_REFERENCE_ROW_COUNT,
      })
    );
    expect(postRes.status).toBe(201);

    const getRes = await GET(
      new Request(`${ROUTE_BASE_URL}?action=sla`, {
        headers: { "x-organization-id": "org_api_sla" },
      })
    );
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as {
      slaReport: {
        sampleCount: number;
        atScaleP95Ms: number | null;
        withinSla: boolean;
        atScaleWithinSla: boolean;
      };
    };
    expect(body.slaReport.sampleCount).toBe(1);
    expect(body.slaReport.atScaleP95Ms).toBe(58.4);
    expect(body.slaReport.withinSla).toBe(true);
    expect(body.slaReport.atScaleWithinSla).toBe(true);
  });

  test("POST returns 400 on invalid JSON or unsupported action", async () => {
    const invalidJsonRes = await POST(
      new Request(ROUTE_BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const unsupportedRes = await POST(
      makeJsonPost({
        action: "drop_everything",
        organizationId: "org_api_err",
      })
    );
    expect(unsupportedRes.status).toBe(400);
    const errBody = (await unsupportedRes.json()) as { error: string };
    expect(errBody.error).toContain("Unsupported POST action");
  });
});
