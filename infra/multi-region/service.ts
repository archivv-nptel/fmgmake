import {
  CLOUDEVENT_TYPE,
  CONTRACT_TIER,
  CONTRACT_VERSION,
  FEATURE_ID,
  RESIDENCY_ALLOWED_REGIONS,
  STORAGE_MODEL,
} from "./types";
import type {
  ConflictResolutionOutcome,
  DegradedModeResult,
  DeregisterShardResult,
  FailoverResult,
  GeoReplicationCloudEvent,
  GeoReplicationErrorCode,
  HlcTimestamp,
  QueuedReplication,
  RegionId,
  RegionalShard,
  RegisterShardInput,
  RegisterShardResult,
  ReplicateEventInput,
  ReplicateEventResult,
  ReplicatedRecord,
  ReplicationHealthSummary,
  ResidencyPolicy,
  SetDegradedModeInput,
  TenantGeoDirectorySnapshot,
  TriggerFailoverInput,
} from "./types";

const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x050c5d1f;
const FNV_PRIME_A = 0x01000193;
const FNV_PRIME_B = 0x0100019b;

export class GeoReplicationError extends Error {
  readonly code: GeoReplicationErrorCode;
  readonly statusCode: number;

  constructor(code: GeoReplicationErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "GeoReplicationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function computeFnv1aDigest(input: string): string {
  let hashA = FNV_OFFSET_A;
  let hashB = FNV_OFFSET_B;
  for (let idx = 0; idx < input.length; idx += 1) {
    const code = input.charCodeAt(idx);
    hashA ^= code;
    hashA = Math.imul(hashA, FNV_PRIME_A) >>> 0;
    hashB ^= code ^ (idx & 0xff);
    hashB = Math.imul(hashB, FNV_PRIME_B) >>> 0;
  }
  const partA = hashA.toString(16).padStart(8, "0");
  const partB = hashB.toString(16).padStart(8, "0");
  return `fnv1a64:${partA}${partB}`;
}

export function canonicalizeForDigest(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForDigest(item)).join(",")}]`;
  }
  const entries = Object.entries(value).toSorted(([keyA], [keyB]) => keyA.localeCompare(keyB));
  const serialized = entries.map(([key, val]) => `${JSON.stringify(key)}:${canonicalizeForDigest(val)}`);
  return `{${serialized.join(",")}}`;
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.physicalTimeMs !== b.physicalTimeMs) {
    return a.physicalTimeMs - b.physicalTimeMs;
  }
  if (a.logicalCounter !== b.logicalCounter) {
    return a.logicalCounter - b.logicalCounter;
  }
  return a.regionId.localeCompare(b.regionId);
}

interface TenantGeoState {
  tenantId: string;
  residencyPolicy: ResidencyPolicy;
  shards: Map<RegionId, RegionalShard>;
  records: Map<string, ReplicatedRecord>;
  queuedReplications: QueuedReplication[];
  degradedMode: boolean;
  degradedReason: string | null;
  lastObservedRtoMs: number;
  eventSequence: number;
}

export class MultiRegionGeoReplicationService {
  private readonly tenants = new Map<string, TenantGeoState>();

  private getOrCreateTenantState(tenantId: string): TenantGeoState {
    const existing = this.tenants.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const created: TenantGeoState = {
      tenantId,
      residencyPolicy: "global",
      shards: new Map<RegionId, RegionalShard>(),
      records: new Map<string, ReplicatedRecord>(),
      queuedReplications: [],
      degradedMode: false,
      degradedReason: null,
      lastObservedRtoMs: 0,
      eventSequence: 0,
    };
    this.tenants.set(tenantId, created);
    return created;
  }

  private assertRegionAllowed(policy: ResidencyPolicy, region: RegionId): void {
    const allowed = RESIDENCY_ALLOWED_REGIONS[policy];
    if (!allowed.includes(region)) {
      throw new GeoReplicationError(
        "RESIDENCY_VIOLATION",
        `Region '${region}' violates tenant data-residency policy '${policy}' (allowed: ${allowed.join(", ")}).`,
        422
      );
    }
  }

  private computeTenantStateDigest(state: TenantGeoState): string {
    const sortedRecords = Array.from(state.records.values())
      .toSorted((a, b) => a.entityKey.localeCompare(b.entityKey))
      .map((rec) => ({
        entityKey: rec.entityKey,
        hlc: rec.hlc,
        stateDigest: rec.stateDigest,
      }));
    const sortedShards = Array.from(state.shards.values())
      .toSorted((a, b) => a.region.localeCompare(b.region))
      .map((shard) => ({
        region: shard.region,
        role: shard.role,
        health: shard.health,
        writePinned: shard.writePinned,
      }));
    return computeFnv1aDigest(
      canonicalizeForDigest({
        tenantId: state.tenantId,
        residencyPolicy: state.residencyPolicy,
        degradedMode: state.degradedMode,
        shards: sortedShards,
        records: sortedRecords,
      })
    );
  }

  private createCloudEvent(
    state: TenantGeoState,
    action: string,
    actorId: string,
    data: Readonly<Record<string, unknown>>
  ): GeoReplicationCloudEvent {
    state.eventSequence += 1;
    const now = new Date().toISOString();
    const idSeed = `${state.tenantId}:${action}:${String(state.eventSequence)}:${now}`;
    return {
      specversion: "1.0",
      id: `evt-${computeFnv1aDigest(idSeed).replace("fnv1a64:", "")}`,
      source: `/infra/multi-region/${STORAGE_MODEL}`,
      type: CLOUDEVENT_TYPE,
      subject: `tenant/${state.tenantId}/${action}`,
      time: now,
      datacontenttype: "application/json",
      data: {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        contractVersion: CONTRACT_VERSION,
        storageModel: STORAGE_MODEL,
        tenantId: state.tenantId,
        actorId,
        action,
        ...data,
      },
    };
  }

  private findPrimaryShard(state: TenantGeoState): RegionalShard | null {
    for (const shard of state.shards.values()) {
      if (shard.role === "primary") {
        return shard;
      }
    }
    return null;
  }

  private findBestHealthyRegion(state: TenantGeoState): RegionalShard | null {
    const primary = this.findPrimaryShard(state);
    if (primary !== null && primary.health === "healthy") {
      return primary;
    }
    const candidates = Array.from(state.shards.values())
      .filter((shard) => shard.health === "healthy")
      .toSorted((a, b) => {
        if (a.replicationLagMs !== b.replicationLagMs) {
          return a.replicationLagMs - b.replicationLagMs;
        }
        return a.region.localeCompare(b.region);
      });
    return candidates[0] ?? null;
  }

  private buildHealthSummary(state: TenantGeoState): ReplicationHealthSummary {
    const shards = Array.from(state.shards.values());
    let healthyShards = 0;
    let degradedShards = 0;
    let offlineShards = 0;
    let maxObservedLagMs = 0;
    let minRpoTargetMs = Number.POSITIVE_INFINITY;
    let minRtoTargetMs = Number.POSITIVE_INFINITY;

    for (const shard of shards) {
      if (shard.health === "healthy") {
        healthyShards += 1;
      } else if (shard.health === "degraded") {
        degradedShards += 1;
      } else {
        offlineShards += 1;
      }
      if (shard.replicationLagMs > maxObservedLagMs) {
        maxObservedLagMs = shard.replicationLagMs;
      }
      if (shard.rpoTargetMs < minRpoTargetMs) {
        minRpoTargetMs = shard.rpoTargetMs;
      }
      if (shard.rtoTargetMs < minRtoTargetMs) {
        minRtoTargetMs = shard.rtoTargetMs;
      }
    }

    const rpoTargetMs = shards.length > 0 && Number.isFinite(minRpoTargetMs) ? minRpoTargetMs : 1000;
    const rtoTargetMs = shards.length > 0 && Number.isFinite(minRtoTargetMs) ? minRtoTargetMs : 5000;
    const rpoCompliant = maxObservedLagMs <= rpoTargetMs;
    const rtoCompliant = state.lastObservedRtoMs <= rtoTargetMs;

    let overallStatus: "healthy" | "degraded" | "critical" = "healthy";
    if (shards.length === 0 || healthyShards === 0 || !rpoCompliant || !rtoCompliant) {
      overallStatus = shards.length === 0 ? "degraded" : "critical";
    } else if (state.degradedMode || degradedShards > 0 || offlineShards > 0) {
      overallStatus = "degraded";
    }

    return {
      totalShards: shards.length,
      healthyShards,
      degradedShards,
      offlineShards,
      maxObservedLagMs,
      rpoTargetMs,
      rtoTargetMs,
      rpoCompliant,
      rtoCompliant,
      overallStatus,
    };
  }

  getDirectorySnapshot(tenantId: string): TenantGeoDirectorySnapshot {
    const state = this.getOrCreateTenantState(tenantId);
    const shards = Array.from(state.shards.values()).toSorted((a, b) => a.region.localeCompare(b.region));
    const primary = this.findPrimaryShard(state);
    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractVersion: CONTRACT_VERSION,
      storageModel: STORAGE_MODEL,
      tenantId,
      residencyPolicy: state.residencyPolicy,
      allowedRegions: RESIDENCY_ALLOWED_REGIONS[state.residencyPolicy],
      primaryRegion: primary !== null ? primary.region : null,
      degradedMode: state.degradedMode,
      degradedReason: state.degradedReason,
      shards,
      health: this.buildHealthSummary(state),
      queuedReplicationsCount: state.queuedReplications.length,
      queuedReplications: state.queuedReplications.map((item) => ({ ...item })),
      stateDigest: this.computeTenantStateDigest(state),
      recordCount: state.records.size,
    };
  }

  registerShard(tenantId: string, input: RegisterShardInput, actorId: string): RegisterShardResult {
    const state = this.getOrCreateTenantState(tenantId);
    const targetPolicy = input.residencyPolicy ?? state.residencyPolicy;

    for (const existingRegion of state.shards.keys()) {
      this.assertRegionAllowed(targetPolicy, existingRegion);
    }
    this.assertRegionAllowed(targetPolicy, input.region);

    state.residencyPolicy = targetPolicy;

    if (input.role === "primary") {
      for (const [regionKey, existingShard] of state.shards.entries()) {
        if (existingShard.role === "primary" && regionKey !== input.region) {
          state.shards.set(regionKey, {
            ...existingShard,
            role: "active-replica",
            writePinned: false,
          });
        }
      }
    }

    const now = new Date().toISOString();
    const initialShard: RegionalShard = {
      region: input.region,
      role: input.role,
      health: input.health,
      replicationLagMs: input.replicationLagMs,
      rpoTargetMs: input.rpoTargetMs,
      rtoTargetMs: input.rtoTargetMs,
      lastSyncAt: now,
      stateDigest: computeFnv1aDigest(`${tenantId}:${input.region}:${input.role}:${now}`),
      writePinned: state.degradedMode && input.role === "primary",
    };

    state.shards.set(input.region, initialShard);
    const tenantDigest = this.computeTenantStateDigest(state);
    const updatedShard: RegionalShard = {
      ...initialShard,
      stateDigest: tenantDigest,
    };
    state.shards.set(input.region, updatedShard);

    const cloudEvent = this.createCloudEvent(state, "register_shard", actorId, {
      region: updatedShard.region,
      role: updatedShard.role,
      health: updatedShard.health,
      residencyPolicy: state.residencyPolicy,
      stateDigest: tenantDigest,
    });

    return {
      tenantId,
      residencyPolicy: state.residencyPolicy,
      shard: updatedShard,
      cloudEvent,
    };
  }

  replicateEvent(tenantId: string, input: ReplicateEventInput, actorId: string): ReplicateEventResult {
    const state = this.getOrCreateTenantState(tenantId);
    this.assertRegionAllowed(state.residencyPolicy, input.sourceRegion);

    const sourceShard = state.shards.get(input.sourceRegion);
    if (sourceShard === undefined) {
      throw new GeoReplicationError(
        "SHARD_NOT_FOUND",
        `Source shard '${input.sourceRegion}' is not registered for tenant '${tenantId}'.`,
        404
      );
    }
    if (sourceShard.health === "offline") {
      throw new GeoReplicationError(
        "SOURCE_SHARD_UNHEALTHY",
        `Source shard '${input.sourceRegion}' is offline and cannot originate writes.`,
        409
      );
    }

    const requestedTargets =
      input.targetRegions !== undefined
        ? input.targetRegions
        : Array.from(state.shards.keys()).filter((region) => region !== input.sourceRegion);

    for (const targetRegion of requestedTargets) {
      this.assertRegionAllowed(state.residencyPolicy, targetRegion);
    }

    const existingRecord = state.records.get(input.entityKey);
    const recordDigest = computeFnv1aDigest(
      canonicalizeForDigest({
        entityKey: input.entityKey,
        payload: input.payload,
        hlc: input.hlc,
      })
    );

    if (existingRecord !== undefined && compareHlc(input.hlc, existingRecord.hlc) <= 0) {
      const conflict: ConflictResolutionOutcome = {
        winner: "existing",
        resolvedHlc: existingRecord.hlc,
        previousHlc: existingRecord.hlc,
        stateDigest: existingRecord.stateDigest,
      };
      const cloudEvent = this.createCloudEvent(state, "replicate_event_superseded", actorId, {
        entityKey: input.entityKey,
        sourceRegion: input.sourceRegion,
        winner: conflict.winner,
        stateDigest: conflict.stateDigest,
      });
      return {
        tenantId,
        entityKey: input.entityKey,
        applied: false,
        queued: false,
        pinnedWriteRegion: null,
        replicatedTo: [],
        skippedRegions: requestedTargets.toSorted((a, b) => a.localeCompare(b)),
        conflict,
        cloudEvent,
      };
    }

    const now = new Date().toISOString();
    const conflict: ConflictResolutionOutcome = {
      winner: "incoming",
      resolvedHlc: input.hlc,
      previousHlc: existingRecord !== undefined ? existingRecord.hlc : null,
      stateDigest: recordDigest,
    };

    if (state.degradedMode) {
      const pinnedPrimary = this.findBestHealthyRegion(state);
      if (pinnedPrimary === null) {
        throw new GeoReplicationError(
          "NO_HEALTHY_FAILOVER_TARGET",
          `No healthy region available to pin writes in degraded mode for tenant '${tenantId}'.`,
          503
        );
      }

      const queuedTargets = requestedTargets
        .filter((region) => region !== pinnedPrimary.region)
        .toSorted((a, b) => a.localeCompare(b));

      const record: ReplicatedRecord = {
        entityKey: input.entityKey,
        payload: input.payload,
        hlc: input.hlc,
        stateDigest: recordDigest,
        replicatedRegions: [pinnedPrimary.region],
        updatedAt: now,
      };
      state.records.set(input.entityKey, record);

      const queueId = `q-${computeFnv1aDigest(
        `${tenantId}:${input.entityKey}:${String(input.hlc.physicalTimeMs)}:${String(state.queuedReplications.length)}`
      ).replace("fnv1a64:", "")}`;

      if (queuedTargets.length > 0) {
        state.queuedReplications.push({
          queueId,
          tenantId,
          entityKey: input.entityKey,
          sourceRegion: pinnedPrimary.region,
          targetRegions: queuedTargets,
          hlc: input.hlc,
          payload: input.payload,
          enqueuedAt: now,
          reason: state.degradedReason ?? "degraded_mode_cross_region_queue",
        });
      }

      const tenantDigest = this.computeTenantStateDigest(state);
      state.shards.set(pinnedPrimary.region, {
        ...pinnedPrimary,
        lastSyncAt: now,
        stateDigest: tenantDigest,
        writePinned: true,
      });

      const cloudEvent = this.createCloudEvent(state, "replicate_event_degraded_queued", actorId, {
        entityKey: input.entityKey,
        pinnedWriteRegion: pinnedPrimary.region,
        queuedTargets,
        stateDigest: recordDigest,
      });

      return {
        tenantId,
        entityKey: input.entityKey,
        applied: true,
        queued: queuedTargets.length > 0,
        pinnedWriteRegion: pinnedPrimary.region,
        replicatedTo: [pinnedPrimary.region],
        skippedRegions: queuedTargets,
        conflict,
        cloudEvent,
      };
    }

    const replicatedTo: RegionId[] = [input.sourceRegion];
    const skippedRegions: RegionId[] = [];

    for (const targetRegion of requestedTargets.toSorted((a, b) => a.localeCompare(b))) {
      const targetShard = state.shards.get(targetRegion);
      if (targetShard === undefined || targetShard.health === "offline") {
        skippedRegions.push(targetRegion);
        continue;
      }
      replicatedTo.push(targetRegion);
    }

    const uniqueReplicated = Array.from(new Set(replicatedTo)).toSorted((a, b) => a.localeCompare(b));
    const record: ReplicatedRecord = {
      entityKey: input.entityKey,
      payload: input.payload,
      hlc: input.hlc,
      stateDigest: recordDigest,
      replicatedRegions: uniqueReplicated,
      updatedAt: now,
    };
    state.records.set(input.entityKey, record);

    const tenantDigest = this.computeTenantStateDigest(state);
    for (const region of uniqueReplicated) {
      const shard = state.shards.get(region);
      if (shard !== undefined) {
        state.shards.set(region, {
          ...shard,
          lastSyncAt: now,
          stateDigest: tenantDigest,
        });
      }
    }

    const cloudEvent = this.createCloudEvent(state, "replicate_event", actorId, {
      entityKey: input.entityKey,
      sourceRegion: input.sourceRegion,
      replicatedTo: uniqueReplicated,
      skippedRegions,
      stateDigest: recordDigest,
    });

    return {
      tenantId,
      entityKey: input.entityKey,
      applied: true,
      queued: false,
      pinnedWriteRegion: null,
      replicatedTo: uniqueReplicated,
      skippedRegions,
      conflict,
      cloudEvent,
    };
  }

  triggerFailover(tenantId: string, input: TriggerFailoverInput, actorId: string): FailoverResult {
    const state = this.getOrCreateTenantState(tenantId);
    this.assertRegionAllowed(state.residencyPolicy, input.targetRegion);

    const targetShard = state.shards.get(input.targetRegion);
    if (targetShard === undefined) {
      throw new GeoReplicationError(
        "SHARD_NOT_FOUND",
        `Failover target shard '${input.targetRegion}' is not registered for tenant '${tenantId}'.`,
        404
      );
    }
    if (targetShard.health === "offline") {
      throw new GeoReplicationError(
        "NO_HEALTHY_FAILOVER_TARGET",
        `Cannot promote offline shard '${input.targetRegion}' to primary.`,
        409
      );
    }

    const previousPrimary = this.findPrimaryShard(state);
    const previousPrimaryRegion = previousPrimary !== null ? previousPrimary.region : null;
    const now = new Date().toISOString();

    if (previousPrimary !== null && previousPrimary.region !== input.targetRegion) {
      state.shards.set(previousPrimary.region, {
        ...previousPrimary,
        role: "standby",
        health: input.markPreviousOffline ? "offline" : previousPrimary.health,
        writePinned: false,
        lastSyncAt: now,
      });
    }

    state.lastObservedRtoMs = input.observedRtoMs;
    const rtoCompliant = input.observedRtoMs <= targetShard.rtoTargetMs;

    state.shards.set(input.targetRegion, {
      ...targetShard,
      role: "primary",
      writePinned: state.degradedMode,
      lastSyncAt: now,
    });

    const tenantDigest = this.computeTenantStateDigest(state);
    const promoted = state.shards.get(input.targetRegion);
    if (promoted !== undefined) {
      state.shards.set(input.targetRegion, {
        ...promoted,
        stateDigest: tenantDigest,
      });
    }

    const cloudEvent = this.createCloudEvent(state, "trigger_failover", actorId, {
      previousPrimary: previousPrimaryRegion,
      newPrimary: input.targetRegion,
      reason: input.reason,
      observedRtoMs: input.observedRtoMs,
      rtoTargetMs: targetShard.rtoTargetMs,
      rtoCompliant,
      stateDigest: tenantDigest,
    });

    return {
      tenantId,
      previousPrimary: previousPrimaryRegion,
      newPrimary: input.targetRegion,
      observedRtoMs: input.observedRtoMs,
      rtoTargetMs: targetShard.rtoTargetMs,
      rtoCompliant,
      cloudEvent,
    };
  }

  setDegradedMode(tenantId: string, input: SetDegradedModeInput, actorId: string): DegradedModeResult {
    const state = this.getOrCreateTenantState(tenantId);
    const now = new Date().toISOString();

    if (input.enabled) {
      const healthyRegion = this.findBestHealthyRegion(state);
      if (healthyRegion === null) {
        throw new GeoReplicationError(
          "NO_HEALTHY_FAILOVER_TARGET",
          `Cannot enter degraded mode without at least one healthy regional shard for tenant '${tenantId}'.`,
          409
        );
      }

      state.degradedMode = true;
      state.degradedReason = input.reason ?? "cross_region_link_degraded";

      for (const [regionKey, shard] of state.shards.entries()) {
        if (regionKey === healthyRegion.region) {
          state.shards.set(regionKey, {
            ...shard,
            role: "primary",
            writePinned: true,
            lastSyncAt: now,
          });
        } else {
          state.shards.set(regionKey, {
            ...shard,
            role: shard.role === "primary" ? "standby" : shard.role,
            writePinned: false,
          });
        }
      }

      const cloudEvent = this.createCloudEvent(state, "set_degraded_mode", actorId, {
        degradedMode: true,
        pinnedPrimaryRegion: healthyRegion.region,
        reason: state.degradedReason,
        queuedReplicationsCount: state.queuedReplications.length,
      });

      return {
        tenantId,
        degradedMode: true,
        pinnedPrimaryRegion: healthyRegion.region,
        reason: state.degradedReason,
        flushedCount: 0,
        queuedReplicationsCount: state.queuedReplications.length,
        cloudEvent,
      };
    }

    state.degradedMode = false;
    state.degradedReason = null;
    for (const [regionKey, shard] of state.shards.entries()) {
      if (shard.writePinned) {
        state.shards.set(regionKey, {
          ...shard,
          writePinned: false,
        });
      }
    }

    let flushedCount = 0;
    if (input.flushQueueOnRecovery && state.queuedReplications.length > 0) {
      const remainingQueue: QueuedReplication[] = [];
      for (const queued of state.queuedReplications) {
        const record = state.records.get(queued.entityKey);
        const healthyTargets = queued.targetRegions.filter((region) => {
          const shard = state.shards.get(region);
          return shard !== undefined && shard.health !== "offline";
        });
        if (record !== undefined && healthyTargets.length > 0) {
          const mergedRegions = Array.from(
            new Set([...record.replicatedRegions, ...healthyTargets])
          ).toSorted((a, b) => a.localeCompare(b));
          state.records.set(queued.entityKey, {
            ...record,
            replicatedRegions: mergedRegions,
            updatedAt: now,
          });
          flushedCount += 1;
        } else {
          remainingQueue.push(queued);
        }
      }
      state.queuedReplications = remainingQueue;
    }

    const primary = this.findPrimaryShard(state);
    const cloudEvent = this.createCloudEvent(state, "set_degraded_mode", actorId, {
      degradedMode: false,
      pinnedPrimaryRegion: null,
      flushedCount,
      queuedReplicationsCount: state.queuedReplications.length,
    });

    return {
      tenantId,
      degradedMode: false,
      pinnedPrimaryRegion: primary !== null ? primary.region : null,
      reason: null,
      flushedCount,
      queuedReplicationsCount: state.queuedReplications.length,
      cloudEvent,
    };
  }

  deregisterShard(tenantId: string, region: RegionId, actorId: string): DeregisterShardResult {
    const state = this.getOrCreateTenantState(tenantId);
    const existing = state.shards.get(region);
    if (existing === undefined) {
      throw new GeoReplicationError(
        "SHARD_NOT_FOUND",
        `Shard '${region}' is not registered for tenant '${tenantId}'.`,
        404
      );
    }
    if (existing.role === "primary") {
      throw new GeoReplicationError(
        "PRIMARY_SHARD_PROTECTED",
        `Cannot deregister active primary shard '${region}'. Trigger failover to another healthy region first.`,
        409
      );
    }

    state.shards.delete(region);
    const remainingRegions = Array.from(state.shards.keys()).toSorted((a, b) => a.localeCompare(b));
    const cloudEvent = this.createCloudEvent(state, "deregister_shard", actorId, {
      removedRegion: region,
      remainingRegions,
    });

    return {
      tenantId,
      removedRegion: region,
      remainingRegions,
      cloudEvent,
    };
  }

  reset(): void {
    this.tenants.clear();
  }
}

export const defaultGeoReplicationService = new MultiRegionGeoReplicationService();
