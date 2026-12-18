import { beforeEach, describe, expect, it } from "vitest";
import {
  CLOUDEVENT_TYPE,
  FEATURE_ID,
  GeoReplicationError,
  MultiRegionGeoReplicationService,
  STORAGE_MODEL,
  computeFnv1aDigest,
} from "./index";

describe("MultiRegionGeoReplicationService (R22-F36)", () => {
  let service: MultiRegionGeoReplicationService;

  beforeEach(() => {
    service = new MultiRegionGeoReplicationService();
  });

  it("registers active-active regional shards and reports SLA health metrics", () => {
    const primary = service.registerShard(
      "tenant-alpha",
      {
        region: "us-east-1",
        role: "primary",
        health: "healthy",
        replicationLagMs: 45,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-ops"
    );

    service.registerShard(
      "tenant-alpha",
      {
        region: "ap-south-1",
        role: "active-replica",
        health: "healthy",
        replicationLagMs: 180,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-ops"
    );

    const snapshot = service.getDirectorySnapshot("tenant-alpha");
    expect(primary.cloudEvent.type).toBe(CLOUDEVENT_TYPE);
    expect(snapshot.featureId).toBe(FEATURE_ID);
    expect(snapshot.storageModel).toBe(STORAGE_MODEL);
    expect(snapshot.primaryRegion).toBe("us-east-1");
    expect(snapshot.shards).toHaveLength(2);
    expect(snapshot.health.maxObservedLagMs).toBe(180);
    expect(snapshot.health.rpoCompliant).toBe(true);
    expect(snapshot.health.rtoCompliant).toBe(true);
    expect(snapshot.health.overallStatus).toBe("healthy");
  });

  it("enforces EU tenant data-residency pinning across shard registration and replication", () => {
    service.registerShard(
      "tenant-eu",
      {
        region: "eu-central-1",
        role: "primary",
        health: "healthy",
        replicationLagMs: 20,
        rpoTargetMs: 500,
        rtoTargetMs: 3000,
        residencyPolicy: "eu-only",
      },
      "actor-eu"
    );

    expect(() =>
      service.registerShard(
        "tenant-eu",
        {
          region: "us-east-1",
          role: "active-replica",
          health: "healthy",
          replicationLagMs: 120,
          rpoTargetMs: 500,
          rtoTargetMs: 3000,
        },
        "actor-eu"
      )
    ).toThrow(GeoReplicationError);

    expect(() =>
      service.replicateEvent(
        "tenant-eu",
        {
          entityKey: "customer:42",
          payload: { status: "active" },
          sourceRegion: "eu-central-1",
          targetRegions: ["ap-northeast-1"],
          hlc: {
            physicalTimeMs: 1_765_000_000_000,
            logicalCounter: 1,
            regionId: "eu-central-1",
          },
        },
        "actor-eu"
      )
    ).toThrow(GeoReplicationError);
  });

  it("resolves HLC/LWW conflicts deterministically with pure-TS FNV-1a state digest", () => {
    service.registerShard(
      "tenant-hlc",
      {
        region: "us-east-1",
        role: "primary",
        health: "healthy",
        replicationLagMs: 30,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-1"
    );
    service.registerShard(
      "tenant-hlc",
      {
        region: "eu-central-1",
        role: "active-replica",
        health: "healthy",
        replicationLagMs: 60,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-1"
    );

    const first = service.replicateEvent(
      "tenant-hlc",
      {
        entityKey: "order:9001",
        payload: { state: "pending", amount: 150 },
        sourceRegion: "us-east-1",
        hlc: {
          physicalTimeMs: 1_765_000_001_000,
          logicalCounter: 2,
          regionId: "us-east-1",
        },
      },
      "actor-1"
    );

    const stale = service.replicateEvent(
      "tenant-hlc",
      {
        entityKey: "order:9001",
        payload: { state: "stale", amount: 100 },
        sourceRegion: "eu-central-1",
        hlc: {
          physicalTimeMs: 1_765_000_001_000,
          logicalCounter: 1,
          regionId: "eu-central-1",
        },
      },
      "actor-1"
    );

    const newer = service.replicateEvent(
      "tenant-hlc",
      {
        entityKey: "order:9001",
        payload: { state: "settled", amount: 150 },
        sourceRegion: "eu-central-1",
        hlc: {
          physicalTimeMs: 1_765_000_001_000,
          logicalCounter: 3,
          regionId: "eu-central-1",
        },
      },
      "actor-1"
    );

    expect(first.applied).toBe(true);
    expect(first.conflict.stateDigest).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(computeFnv1aDigest("deterministic")).toBe(computeFnv1aDigest("deterministic"));
    expect(stale.applied).toBe(false);
    expect(stale.conflict.winner).toBe("existing");
    expect(newer.applied).toBe(true);
    expect(newer.conflict.winner).toBe("incoming");
    expect(newer.replicatedTo).toEqual(["eu-central-1", "us-east-1"]);
  });

  it("promotes a healthy secondary shard during regional failover and enforces RTO SLA", () => {
    service.registerShard(
      "tenant-failover",
      {
        region: "us-east-1",
        role: "primary",
        health: "healthy",
        replicationLagMs: 15,
        rpoTargetMs: 1000,
        rtoTargetMs: 4000,
      },
      "actor-sre"
    );
    service.registerShard(
      "tenant-failover",
      {
        region: "ap-northeast-1",
        role: "active-replica",
        health: "healthy",
        replicationLagMs: 90,
        rpoTargetMs: 1000,
        rtoTargetMs: 4000,
      },
      "actor-sre"
    );

    const result = service.triggerFailover(
      "tenant-failover",
      {
        targetRegion: "ap-northeast-1",
        reason: "us_east_1_outage",
        markPreviousOffline: true,
        observedRtoMs: 1850,
      },
      "actor-sre"
    );

    expect(result.previousPrimary).toBe("us-east-1");
    expect(result.newPrimary).toBe("ap-northeast-1");
    expect(result.rtoCompliant).toBe(true);

    const snapshot = service.getDirectorySnapshot("tenant-failover");
    expect(snapshot.primaryRegion).toBe("ap-northeast-1");
    const oldPrimary = snapshot.shards.find((s) => s.region === "us-east-1");
    expect(oldPrimary?.health).toBe("offline");
    expect(oldPrimary?.role).toBe("standby");
  });

  it("supports SES-2 degraded mode by pinning writes to primary healthy region and queueing replication", () => {
    service.registerShard(
      "tenant-ses2",
      {
        region: "us-east-1",
        role: "primary",
        health: "healthy",
        replicationLagMs: 25,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-sre"
    );
    service.registerShard(
      "tenant-ses2",
      {
        region: "ap-south-1",
        role: "active-replica",
        health: "healthy",
        replicationLagMs: 110,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-sre"
    );

    const degraded = service.setDegradedMode(
      "tenant-ses2",
      {
        enabled: true,
        reason: "transatlantic_link_jitter",
        flushQueueOnRecovery: true,
      },
      "actor-sre"
    );
    expect(degraded.degradedMode).toBe(true);
    expect(degraded.pinnedPrimaryRegion).toBe("us-east-1");

    const replicated = service.replicateEvent(
      "tenant-ses2",
      {
        entityKey: "ledger:77",
        payload: { balance: 500 },
        sourceRegion: "us-east-1",
        hlc: {
          physicalTimeMs: 1_765_000_002_000,
          logicalCounter: 1,
          regionId: "us-east-1",
        },
      },
      "actor-sre"
    );

    expect(replicated.applied).toBe(true);
    expect(replicated.queued).toBe(true);
    expect(replicated.pinnedWriteRegion).toBe("us-east-1");
    expect(replicated.replicatedTo).toEqual(["us-east-1"]);
    expect(replicated.skippedRegions).toEqual(["ap-south-1"]);

    const recovered = service.setDegradedMode(
      "tenant-ses2",
      {
        enabled: false,
        flushQueueOnRecovery: true,
      },
      "actor-sre"
    );
    expect(recovered.degradedMode).toBe(false);
    expect(recovered.flushedCount).toBe(1);
    expect(recovered.queuedReplicationsCount).toBe(0);
  });

  it("deregisters replica shards and protects the active primary shard", () => {
    service.registerShard(
      "tenant-dereg",
      {
        region: "us-east-1",
        role: "primary",
        health: "healthy",
        replicationLagMs: 10,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-ops"
    );
    service.registerShard(
      "tenant-dereg",
      {
        region: "ap-south-1",
        role: "active-replica",
        health: "healthy",
        replicationLagMs: 50,
        rpoTargetMs: 1000,
        rtoTargetMs: 5000,
      },
      "actor-ops"
    );

    expect(() => service.deregisterShard("tenant-dereg", "us-east-1", "actor-ops")).toThrow(
      GeoReplicationError
    );

    const removed = service.deregisterShard("tenant-dereg", "ap-south-1", "actor-ops");
    expect(removed.removedRegion).toBe("ap-south-1");
    expect(removed.remainingRegions).toEqual(["us-east-1"]);
  });
});
