export const R22_F09_FEATURE_ID = "R22-F09" as const;
export const R22_F09_CONTRACT_TIER = "OWN-19" as const;
export const R22_F09_CONTRACT_PROTO = "contracts.auth.rebac.grpc.v1" as const;
export const R22_F09_STORAGE_MODEL = "fmgmake_reliability_incidents_f09" as const;
export const R22_F09_CLOUD_EVENT_TYPE = "com.meridian.r22.r22_authzed_rebac_tenant_isolation.v1" as const;

export type RebacPermissionCategory = "read" | "mutate";

export type RebacIncidentCategory =
  | "cross_tenant_idor"
  | "degraded_fail_closed"
  | "tuple_isolation_violation";

export type RebacIncidentSeverity = "medium" | "high" | "critical";

export type RebacServiceErrorCode =
  | "CROSS_TENANT_FORBIDDEN"
  | "TUPLE_NOT_FOUND"
  | "DEGRADED_MUTATION_BLOCKED"
  | "INVALID_TUPLE";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface RelationshipTuple {
  readonly tupleId: string;
  readonly tenantId: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly relation: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly zanzibarString: string;
  readonly zedToken: string;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface WriteTupleInput {
  readonly tenantId: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly relation: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly actor: ActorContext;
}

export interface CheckPermissionInput {
  readonly tenantId: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly permission: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly consistencyZedToken?: string;
  readonly actor: ActorContext;
}

export interface CheckPermissionDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly zedToken: string;
  readonly degradedMode: boolean;
  readonly cacheHit: boolean;
  readonly permissionCategory: RebacPermissionCategory;
  readonly tenantIsolated: boolean;
  readonly checkedAt: string;
  readonly incidentId?: string;
}

export interface ReliabilityIncidentRecord {
  readonly incidentId: string;
  readonly storageModel: typeof R22_F09_STORAGE_MODEL;
  readonly featureId: typeof R22_F09_FEATURE_ID;
  readonly contractTier: typeof R22_F09_CONTRACT_TIER;
  readonly tenantId: string;
  readonly actorId: string;
  readonly severity: RebacIncidentSeverity;
  readonly category: RebacIncidentCategory;
  readonly message: string;
  readonly resourceRef: string;
  readonly recordedAt: string;
}

export interface RebacCloudEventData {
  readonly action: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly zedToken: string;
  readonly outcome: string;
  readonly detail: string;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof R22_F09_CLOUD_EVENT_TYPE;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export interface DegradedModeState {
  readonly enabled: boolean;
  readonly reason: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface WriteTupleResult {
  readonly tuple: RelationshipTuple;
  readonly zedToken: string;
  readonly event: CloudEventEnvelope<RebacCloudEventData>;
}

export interface DeleteTupleResult {
  readonly deletedTupleId: string;
  readonly zedToken: string;
  readonly event: CloudEventEnvelope<RebacCloudEventData>;
}

export interface RebacTelemetrySnapshot {
  readonly featureId: typeof R22_F09_FEATURE_ID;
  readonly contractTier: typeof R22_F09_CONTRACT_TIER;
  readonly contractProto: typeof R22_F09_CONTRACT_PROTO;
  readonly storageModel: typeof R22_F09_STORAGE_MODEL;
  readonly cloudEventType: typeof R22_F09_CLOUD_EVENT_TYPE;
  readonly tenantId: string;
  readonly zedToken: string;
  readonly degradedMode: DegradedModeState;
  readonly tuples: readonly RelationshipTuple[];
  readonly incidents: readonly ReliabilityIncidentRecord[];
  readonly recentEvents: readonly CloudEventEnvelope<RebacCloudEventData>[];
}
