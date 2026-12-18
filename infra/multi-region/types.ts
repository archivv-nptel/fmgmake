import { z } from "zod";

export const FEATURE_ID = "R22-F36" as const;
export const CONTRACT_TIER = "Core-Unique" as const;
export const CONTRACT_VERSION = "internal.core.v1" as const;
export const STORAGE_MODEL = "fmgmake_regional_shard_directory_f36" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.active_active_multi_region_geo_replication.v1" as const;

export const SUPPORTED_REGIONS = ["us-east-1", "eu-central-1", "ap-south-1", "ap-northeast-1"] as const;

export const RegionIdSchema = z.enum(SUPPORTED_REGIONS);
export type RegionId = z.infer<typeof RegionIdSchema>;

export const ResidencyPolicySchema = z.enum(["global", "eu-only", "us-only", "apac-only"]);
export type ResidencyPolicy = z.infer<typeof ResidencyPolicySchema>;

export const RESIDENCY_ALLOWED_REGIONS: Readonly<Record<ResidencyPolicy, readonly RegionId[]>> = {
  global: ["us-east-1", "eu-central-1", "ap-south-1", "ap-northeast-1"],
  "eu-only": ["eu-central-1"],
  "us-only": ["us-east-1"],
  "apac-only": ["ap-south-1", "ap-northeast-1"],
};

export const ShardRoleSchema = z.enum(["primary", "active-replica", "standby"]);
export type ShardRole = z.infer<typeof ShardRoleSchema>;

export const ShardHealthSchema = z.enum(["healthy", "degraded", "offline"]);
export type ShardHealth = z.infer<typeof ShardHealthSchema>;

export const HlcTimestampSchema = z.object({
  physicalTimeMs: z.number().int().nonnegative(),
  logicalCounter: z.number().int().nonnegative(),
  regionId: RegionIdSchema,
});
export type HlcTimestamp = z.infer<typeof HlcTimestampSchema>;

export const ReplicationPayloadValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type ReplicationPayloadValue = z.infer<typeof ReplicationPayloadValueSchema>;

export const ReplicationPayloadSchema = z.record(z.string().min(1), ReplicationPayloadValueSchema);
export type ReplicationPayload = z.infer<typeof ReplicationPayloadSchema>;

export const RegisterShardInputSchema = z.object({
  region: RegionIdSchema,
  role: ShardRoleSchema.default("active-replica"),
  health: ShardHealthSchema.default("healthy"),
  replicationLagMs: z.number().int().nonnegative().default(0),
  rpoTargetMs: z.number().int().positive().default(1000),
  rtoTargetMs: z.number().int().positive().default(5000),
  residencyPolicy: ResidencyPolicySchema.optional(),
});
export type RegisterShardInput = z.infer<typeof RegisterShardInputSchema>;

export const ReplicateEventInputSchema = z.object({
  entityKey: z.string().min(1).max(256),
  payload: ReplicationPayloadSchema,
  sourceRegion: RegionIdSchema,
  hlc: HlcTimestampSchema,
  targetRegions: z.array(RegionIdSchema).optional(),
});
export type ReplicateEventInput = z.infer<typeof ReplicateEventInputSchema>;

export const TriggerFailoverInputSchema = z.object({
  targetRegion: RegionIdSchema,
  reason: z.string().min(1).max(512).default("manual_failover"),
  markPreviousOffline: z.boolean().default(true),
  observedRtoMs: z.number().int().nonnegative().default(1200),
});
export type TriggerFailoverInput = z.infer<typeof TriggerFailoverInputSchema>;

export const SetDegradedModeInputSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().min(1).max(512).optional(),
  flushQueueOnRecovery: z.boolean().default(true),
});
export type SetDegradedModeInput = z.infer<typeof SetDegradedModeInputSchema>;

export interface RegionalShard {
  region: RegionId;
  role: ShardRole;
  health: ShardHealth;
  replicationLagMs: number;
  rpoTargetMs: number;
  rtoTargetMs: number;
  lastSyncAt: string;
  stateDigest: string;
  writePinned: boolean;
}

export interface ReplicatedRecord {
  entityKey: string;
  payload: ReplicationPayload;
  hlc: HlcTimestamp;
  stateDigest: string;
  replicatedRegions: RegionId[];
  updatedAt: string;
}

export interface QueuedReplication {
  queueId: string;
  tenantId: string;
  entityKey: string;
  sourceRegion: RegionId;
  targetRegions: RegionId[];
  hlc: HlcTimestamp;
  payload: ReplicationPayload;
  enqueuedAt: string;
  reason: string;
}

export interface GeoReplicationCloudEvent {
  specversion: "1.0";
  id: string;
  source: string;
  type: typeof CLOUDEVENT_TYPE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: Readonly<Record<string, unknown>>;
}

export interface ReplicationHealthSummary {
  totalShards: number;
  healthyShards: number;
  degradedShards: number;
  offlineShards: number;
  maxObservedLagMs: number;
  rpoTargetMs: number;
  rtoTargetMs: number;
  rpoCompliant: boolean;
  rtoCompliant: boolean;
  overallStatus: "healthy" | "degraded" | "critical";
}

export interface TenantGeoDirectorySnapshot {
  featureId: typeof FEATURE_ID;
  contractTier: typeof CONTRACT_TIER;
  contractVersion: typeof CONTRACT_VERSION;
  storageModel: typeof STORAGE_MODEL;
  tenantId: string;
  residencyPolicy: ResidencyPolicy;
  allowedRegions: readonly RegionId[];
  primaryRegion: RegionId | null;
  degradedMode: boolean;
  degradedReason: string | null;
  shards: RegionalShard[];
  health: ReplicationHealthSummary;
  queuedReplicationsCount: number;
  queuedReplications: QueuedReplication[];
  stateDigest: string;
  recordCount: number;
}

export interface ConflictResolutionOutcome {
  winner: "incoming" | "existing";
  resolvedHlc: HlcTimestamp;
  previousHlc: HlcTimestamp | null;
  stateDigest: string;
}

export interface RegisterShardResult {
  tenantId: string;
  residencyPolicy: ResidencyPolicy;
  shard: RegionalShard;
  cloudEvent: GeoReplicationCloudEvent;
}

export interface ReplicateEventResult {
  tenantId: string;
  entityKey: string;
  applied: boolean;
  queued: boolean;
  pinnedWriteRegion: RegionId | null;
  replicatedTo: RegionId[];
  skippedRegions: RegionId[];
  conflict: ConflictResolutionOutcome;
  cloudEvent: GeoReplicationCloudEvent;
}

export interface FailoverResult {
  tenantId: string;
  previousPrimary: RegionId | null;
  newPrimary: RegionId;
  observedRtoMs: number;
  rtoTargetMs: number;
  rtoCompliant: boolean;
  cloudEvent: GeoReplicationCloudEvent;
}

export interface DegradedModeResult {
  tenantId: string;
  degradedMode: boolean;
  pinnedPrimaryRegion: RegionId | null;
  reason: string | null;
  flushedCount: number;
  queuedReplicationsCount: number;
  cloudEvent: GeoReplicationCloudEvent;
}

export interface DeregisterShardResult {
  tenantId: string;
  removedRegion: RegionId;
  remainingRegions: RegionId[];
  cloudEvent: GeoReplicationCloudEvent;
}

export interface ActorContext {
  actorId: string;
  tenantId: string;
  roles: string[];
}

export type GeoReplicationErrorCode =
  | "RESIDENCY_VIOLATION"
  | "SHARD_NOT_FOUND"
  | "PRIMARY_SHARD_PROTECTED"
  | "NO_HEALTHY_FAILOVER_TARGET"
  | "SOURCE_SHARD_UNHEALTHY";
