import {
  R22_F09_CLOUD_EVENT_TYPE,
  R22_F09_CONTRACT_PROTO,
  R22_F09_CONTRACT_TIER,
  R22_F09_FEATURE_ID,
  R22_F09_STORAGE_MODEL,
} from "./types";
import type {
  ActorContext,
  CheckPermissionDecision,
  CheckPermissionInput,
  CloudEventEnvelope,
  DegradedModeState,
  DeleteTupleResult,
  RebacCloudEventData,
  RebacIncidentCategory,
  RebacIncidentSeverity,
  RebacPermissionCategory,
  RebacServiceErrorCode,
  RebacTelemetrySnapshot,
  RelationshipTuple,
  ReliabilityIncidentRecord,
  WriteTupleInput,
  WriteTupleResult,
} from "./types";

const READ_ONLY_PERMISSIONS: ReadonlySet<string> = new Set([
  "viewer",
  "reader",
  "view",
  "read",
  "list",
  "inspect",
]);

const RELATION_GRANTS: Readonly<Record<string, readonly string[]>> = {
  owner: [
    "owner",
    "admin",
    "editor",
    "writer",
    "write",
    "delete",
    "commenter",
    "viewer",
    "reader",
    "view",
    "read",
    "list",
    "inspect",
  ],
  admin: [
    "admin",
    "editor",
    "writer",
    "write",
    "delete",
    "commenter",
    "viewer",
    "reader",
    "view",
    "read",
    "list",
    "inspect",
  ],
  editor: ["editor", "writer", "write", "commenter", "viewer", "reader", "view", "read", "list", "inspect"],
  writer: ["writer", "write", "commenter", "viewer", "reader", "view", "read"],
  commenter: ["commenter", "viewer", "reader", "view", "read"],
  viewer: ["viewer", "reader", "view", "read", "list", "inspect"],
  reader: ["reader", "viewer", "read", "view"],
};

interface CachedReadEntry {
  readonly allowed: boolean;
  readonly zedToken: string;
  readonly cachedAt: string;
}

export class RebacDomainError extends Error {
  public readonly code: RebacServiceErrorCode;
  public readonly status: number;
  public readonly incidentId?: string;

  public constructor(code: RebacServiceErrorCode, status: number, message: string, incidentId?: string) {
    super(message);
    this.name = "RebacDomainError";
    this.code = code;
    this.status = status;
    this.incidentId = incidentId;
  }
}

export function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeZedToken(
  tenantId: string,
  revision: number,
  tupleCount: number,
  fingerprint: string
): string {
  const payload = `${tenantId}|${revision}|${tupleCount}|${fingerprint}`;
  const partA = fnv1a32Hex(payload);
  const partB = fnv1a32Hex(`r22-f09:${payload}`);
  return `zt_r22_${revision}_${partA}${partB}`;
}

export function formatZanzibarTuple(
  objectType: string,
  objectId: string,
  relation: string,
  subjectType: string,
  subjectId: string
): string {
  return `${objectType}:${objectId}#${relation}@${subjectType}:${subjectId}`;
}

export function classifyPermission(permission: string): RebacPermissionCategory {
  return READ_ONLY_PERMISSIONS.has(permission.toLowerCase()) ? "read" : "mutate";
}

export function relationGrantsPermission(relation: string, permission: string): boolean {
  const normalizedRelation = relation.toLowerCase();
  const normalizedPermission = permission.toLowerCase();
  if (normalizedRelation === normalizedPermission) {
    return true;
  }
  const granted = RELATION_GRANTS[normalizedRelation];
  return granted ? granted.includes(normalizedPermission) : false;
}

function buildReadCacheKey(input: CheckPermissionInput): string {
  return [
    input.tenantId,
    input.objectType,
    input.objectId,
    input.permission.toLowerCase(),
    input.subjectType,
    input.subjectId,
  ].join("|");
}

export class AuthzedRebacService {
  private readonly tuples = new Map<string, RelationshipTuple>();
  private readonly incidents: ReliabilityIncidentRecord[] = [];
  private readonly events: CloudEventEnvelope<RebacCloudEventData>[] = [];
  private readonly readCache = new Map<string, CachedReadEntry>();
  private readonly zedTokenByTenant = new Map<string, string>();
  private revision = 0;
  private sequence = 0;
  private degradedMode: DegradedModeState = {
    enabled: false,
    reason: "nominal",
    updatedAt: new Date(0).toISOString(),
    updatedBy: "system",
  };

  public writeTuple(input: WriteTupleInput): WriteTupleResult {
    const zanzibarString = formatZanzibarTuple(
      input.objectType,
      input.objectId,
      input.relation,
      input.subjectType,
      input.subjectId
    );
    this.assertTenantBoundary(input.tenantId, input.actor, zanzibarString);
    this.assertNotDegradedForMutation(input.tenantId, input.actor, zanzibarString);

    this.revision += 1;
    const tupleId = `tup_${fnv1a32Hex(`${input.tenantId}|${zanzibarString}`)}`;
    const tenantTupleCount = this.countTenantTuples(input.tenantId) + (this.tuples.has(tupleId) ? 0 : 1);
    const zedToken = computeZedToken(input.tenantId, this.revision, tenantTupleCount, zanzibarString);

    const tuple: RelationshipTuple = {
      tupleId,
      tenantId: input.tenantId,
      objectType: input.objectType,
      objectId: input.objectId,
      relation: input.relation,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      zanzibarString,
      zedToken,
      createdAt: new Date().toISOString(),
      createdBy: input.actor.actorId,
    };

    this.tuples.set(tupleId, tuple);
    this.zedTokenByTenant.set(input.tenantId, zedToken);
    this.invalidateTenantReadCache(input.tenantId);

    const event = this.emitCloudEvent({
      action: "write_tuple",
      tenantId: input.tenantId,
      actorId: input.actor.actorId,
      zedToken,
      outcome: "written",
      detail: zanzibarString,
    });

    return { tuple, zedToken, event };
  }

  public checkPermission(input: CheckPermissionInput): CheckPermissionDecision {
    const resourceRef = formatZanzibarTuple(
      input.objectType,
      input.objectId,
      input.permission,
      input.subjectType,
      input.subjectId
    );
    this.assertTenantBoundary(input.tenantId, input.actor, resourceRef);

    const permissionCategory = classifyPermission(input.permission);
    if (this.degradedMode.enabled) {
      return this.evaluateDegradedPermission(input, permissionCategory, resourceRef);
    }

    return this.evaluateLivePermission(input, permissionCategory, resourceRef);
  }

  public deleteTuple(tupleId: string, actor: ActorContext): DeleteTupleResult {
    const existing = this.tuples.get(tupleId);
    if (!existing) {
      throw new RebacDomainError("TUPLE_NOT_FOUND", 404, `Tuple '${tupleId}' was not found.`);
    }

    this.assertTenantBoundary(existing.tenantId, actor, existing.zanzibarString);
    this.assertNotDegradedForMutation(existing.tenantId, actor, existing.zanzibarString);

    this.tuples.delete(tupleId);
    this.revision += 1;
    const zedToken = computeZedToken(
      existing.tenantId,
      this.revision,
      this.countTenantTuples(existing.tenantId),
      `delete:${tupleId}`
    );
    this.zedTokenByTenant.set(existing.tenantId, zedToken);
    this.invalidateTenantReadCache(existing.tenantId);

    const event = this.emitCloudEvent({
      action: "delete_tuple",
      tenantId: existing.tenantId,
      actorId: actor.actorId,
      zedToken,
      outcome: "deleted",
      detail: existing.zanzibarString,
    });

    return { deletedTupleId: tupleId, zedToken, event };
  }

  public setDegradedMode(enabled: boolean, reason: string, actor: ActorContext): DegradedModeState {
    const updatedAt = new Date().toISOString();
    this.degradedMode = {
      enabled,
      reason,
      updatedAt,
      updatedBy: actor.actorId,
    };

    const zedToken = this.resolveTenantZedToken(actor.tenantId);
    this.emitCloudEvent({
      action: "set_degraded_mode",
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      zedToken,
      outcome: enabled ? "degraded_enabled" : "degraded_disabled",
      detail: reason,
    });

    return this.degradedMode;
  }

  public getTelemetry(tenantId: string, actor: ActorContext): RebacTelemetrySnapshot {
    this.assertTenantBoundary(tenantId, actor, `tenant:${tenantId}#telemetry`);
    const tuples = Array.from(this.tuples.values())
      .filter((tuple) => tuple.tenantId === tenantId)
      .toSorted((left, right) => left.tupleId.localeCompare(right.tupleId));
    const incidents = this.incidents.filter((item) => item.tenantId === tenantId);
    const recentEvents = this.events.filter((item) => item.data.tenantId === tenantId);

    return {
      featureId: R22_F09_FEATURE_ID,
      contractTier: R22_F09_CONTRACT_TIER,
      contractProto: R22_F09_CONTRACT_PROTO,
      storageModel: R22_F09_STORAGE_MODEL,
      cloudEventType: R22_F09_CLOUD_EVENT_TYPE,
      tenantId,
      zedToken: this.resolveTenantZedToken(tenantId),
      degradedMode: this.degradedMode,
      tuples,
      incidents,
      recentEvents,
    };
  }

  public getAllIncidents(): readonly ReliabilityIncidentRecord[] {
    return [...this.incidents];
  }

  public reset(): void {
    this.tuples.clear();
    this.incidents.length = 0;
    this.events.length = 0;
    this.readCache.clear();
    this.zedTokenByTenant.clear();
    this.revision = 0;
    this.sequence = 0;
    this.degradedMode = {
      enabled: false,
      reason: "nominal",
      updatedAt: new Date(0).toISOString(),
      updatedBy: "system",
    };
  }

  private assertTenantBoundary(targetTenantId: string, actor: ActorContext, resourceRef: string): void {
    if (actor.tenantId === targetTenantId) {
      return;
    }

    const incident = this.recordIncident({
      tenantId: targetTenantId,
      actorId: actor.actorId,
      severity: "critical",
      category: "cross_tenant_idor",
      message: `Cross-tenant access denied for actor '${actor.actorId}' from tenant '${actor.tenantId}' targeting '${targetTenantId}'.`,
      resourceRef,
    });

    this.emitCloudEvent({
      action: "tenant_isolation_violation",
      tenantId: targetTenantId,
      actorId: actor.actorId,
      zedToken: this.resolveTenantZedToken(targetTenantId),
      outcome: "denied_403",
      detail: `${incident.incidentId}:${resourceRef}`,
    });

    throw new RebacDomainError(
      "CROSS_TENANT_FORBIDDEN",
      403,
      `Cross-tenant access to '${targetTenantId}' is forbidden.`,
      incident.incidentId
    );
  }

  private assertNotDegradedForMutation(tenantId: string, actor: ActorContext, resourceRef: string): void {
    if (!this.degradedMode.enabled) {
      return;
    }

    const incident = this.recordIncident({
      tenantId,
      actorId: actor.actorId,
      severity: "high",
      category: "degraded_fail_closed",
      message: `SES-2 degraded mode blocked mutating ReBAC operation on '${resourceRef}'.`,
      resourceRef,
    });

    throw new RebacDomainError(
      "DEGRADED_MUTATION_BLOCKED",
      503,
      "ReBAC store is in SES-2 degraded mode; mutating operations are fail-closed.",
      incident.incidentId
    );
  }

  private evaluateDegradedPermission(
    input: CheckPermissionInput,
    permissionCategory: RebacPermissionCategory,
    resourceRef: string
  ): CheckPermissionDecision {
    const checkedAt = new Date().toISOString();
    const zedToken = this.resolveTenantZedToken(input.tenantId);

    if (permissionCategory === "mutate") {
      const incident = this.recordIncident({
        tenantId: input.tenantId,
        actorId: input.actor.actorId,
        severity: "high",
        category: "degraded_fail_closed",
        message: `SES-2 degraded mode denied mutating permission '${input.permission}' on '${resourceRef}'.`,
        resourceRef,
      });

      return {
        allowed: false,
        reason: "degraded_mode_fail_closed_mutation",
        zedToken,
        degradedMode: true,
        cacheHit: false,
        permissionCategory,
        tenantIsolated: true,
        checkedAt,
        incidentId: incident.incidentId,
      };
    }

    const cached = this.readCache.get(buildReadCacheKey(input));
    if (cached && cached.allowed) {
      return {
        allowed: true,
        reason: "degraded_mode_verified_read_cache_hit",
        zedToken: cached.zedToken,
        degradedMode: true,
        cacheHit: true,
        permissionCategory,
        tenantIsolated: true,
        checkedAt,
      };
    }

    return {
      allowed: false,
      reason: "degraded_mode_read_cache_miss",
      zedToken,
      degradedMode: true,
      cacheHit: false,
      permissionCategory,
      tenantIsolated: true,
      checkedAt,
    };
  }

  private evaluateLivePermission(
    input: CheckPermissionInput,
    permissionCategory: RebacPermissionCategory,
    resourceRef: string
  ): CheckPermissionDecision {
    const checkedAt = new Date().toISOString();
    const zedToken = this.resolveTenantZedToken(input.tenantId);
    const allowed = this.hasMatchingTuple(input);

    if (permissionCategory === "read") {
      this.readCache.set(buildReadCacheKey(input), {
        allowed,
        zedToken,
        cachedAt: checkedAt,
      });
    }

    this.emitCloudEvent({
      action: "check_permission",
      tenantId: input.tenantId,
      actorId: input.actor.actorId,
      zedToken,
      outcome: allowed ? "allowed" : "denied",
      detail: resourceRef,
    });

    return {
      allowed,
      reason: allowed ? "tuple_match" : "no_matching_tuple",
      zedToken,
      degradedMode: false,
      cacheHit: false,
      permissionCategory,
      tenantIsolated: true,
      checkedAt,
    };
  }

  private hasMatchingTuple(input: CheckPermissionInput): boolean {
    for (const tuple of this.tuples.values()) {
      const sameScope =
        tuple.tenantId === input.tenantId &&
        tuple.objectType === input.objectType &&
        tuple.objectId === input.objectId &&
        tuple.subjectType === input.subjectType &&
        tuple.subjectId === input.subjectId;
      if (sameScope && relationGrantsPermission(tuple.relation, input.permission)) {
        return true;
      }
    }
    return false;
  }

  private countTenantTuples(tenantId: string): number {
    let count = 0;
    for (const tuple of this.tuples.values()) {
      if (tuple.tenantId === tenantId) {
        count += 1;
      }
    }
    return count;
  }

  private resolveTenantZedToken(tenantId: string): string {
    const existing = this.zedTokenByTenant.get(tenantId);
    if (existing) {
      return existing;
    }
    const initial = computeZedToken(tenantId, 0, 0, "genesis");
    this.zedTokenByTenant.set(tenantId, initial);
    return initial;
  }

  private invalidateTenantReadCache(tenantId: string): void {
    const prefix = `${tenantId}|`;
    for (const key of this.readCache.keys()) {
      if (key.startsWith(prefix)) {
        this.readCache.delete(key);
      }
    }
  }

  private recordIncident(params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly severity: RebacIncidentSeverity;
    readonly category: RebacIncidentCategory;
    readonly message: string;
    readonly resourceRef: string;
  }): ReliabilityIncidentRecord {
    this.sequence += 1;
    const recordedAt = new Date().toISOString();
    const digest = fnv1a32Hex(`${params.tenantId}|${params.actorId}|${params.category}|${this.sequence}`);
    const incident: ReliabilityIncidentRecord = {
      incidentId: `inc_f09_${this.sequence}_${digest}`,
      storageModel: R22_F09_STORAGE_MODEL,
      featureId: R22_F09_FEATURE_ID,
      contractTier: R22_F09_CONTRACT_TIER,
      tenantId: params.tenantId,
      actorId: params.actorId,
      severity: params.severity,
      category: params.category,
      message: params.message,
      resourceRef: params.resourceRef,
      recordedAt,
    };
    this.incidents.push(incident);
    return incident;
  }

  private emitCloudEvent(data: RebacCloudEventData): CloudEventEnvelope<RebacCloudEventData> {
    this.sequence += 1;
    const time = new Date().toISOString();
    const eventDigest = fnv1a32Hex(`${data.tenantId}|${data.action}|${data.zedToken}|${this.sequence}`);
    const envelope: CloudEventEnvelope<RebacCloudEventData> = {
      specversion: "1.0",
      id: `evt_f09_${this.sequence}_${eventDigest}`,
      source: `/meridian/${R22_F09_CONTRACT_PROTO}`,
      type: R22_F09_CLOUD_EVENT_TYPE,
      time,
      subject: `${data.tenantId}/${data.action}`,
      datacontenttype: "application/json",
      data,
    };
    this.events.push(envelope);
    return envelope;
  }
}

export function createAuthzedRebacService(): AuthzedRebacService {
  return new AuthzedRebacService();
}

export const defaultRebacService = createAuthzedRebacService();
