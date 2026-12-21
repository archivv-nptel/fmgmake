import { createHash } from "node:crypto";
import {
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  type OpenMlsRoomMetadata,
  type OpenMlsValidationResult,
  type Own19PermissionCheckPayload,
  type Own19RelationshipMutation,
  SES1_READ_CACHE_TTL_MS,
  SES2_CIRCUIT_BREAKER,
  SES2_RETRY_MAX_ATTEMPTS,
  SES2_TIMEOUTS_MS,
  type Ses2ErrorEnvelope,
} from "./contracts/own19_rebac_openmls_v1";
import { validateOpenMlsNoDowngrade } from "./shared_authzed_spicedb_rebac_service_schema";
import type {
  CheckPermissionAdapterResult,
  HealthProbeAdapterResult,
  SharedRebacAdapterPort,
  WriteRelationshipsAdapterResult,
} from "./shared_authzed_spicedb_rebac_service_service";

/**
 * Structural subset of `TAuthzedClient` from `apps/web/lib/authzed/client.ts`.
 * Kept free of `"server-only"` and Next.js imports so `core/shared` remains 100%
 * standalone Node/L1 compatible.
 */
export interface AuthzedClientLike {
  cacheGeneration?: () => number | null;
  checkPermission(check: Own19PermissionCheckPayload): Promise<{ allowed: boolean; zedToken?: string }>;
  writeRelationships(
    updates: ReadonlyArray<{
      operation: "touch" | "delete";
      relationship: {
        relation: string;
        resource: { objectId: string; objectType: string };
        subject: { objectId: string; objectType: string; relation?: string };
      };
    }>,
    options?: { deadline?: number }
  ): Promise<{ writtenAt?: string } | void>;
  readSchema?: () => Promise<{ schemaText: string }>;
}

export interface Own19ProviderUnavailableErrorOptions {
  correlationId: string;
  retryable?: boolean;
  degradedFallbackUsed?: boolean;
  message?: string;
  cause?: unknown;
}

/**
 * Structured [SES-2] fail-closed provider unavailability error.
 */
export class Own19ProviderUnavailableError extends Error {
  readonly envelope: Ses2ErrorEnvelope;
  readonly httpStatus = 503 as const;

  constructor(options: Own19ProviderUnavailableErrorOptions) {
    const message =
      options.message ?? `Authzed/SpiceDB provider unavailable (${OWN19_PROVIDER_UNAVAILABLE_CODE})`;
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "Own19ProviderUnavailableError";
    this.envelope = {
      code: OWN19_PROVIDER_UNAVAILABLE_CODE,
      retryable: options.retryable ?? true,
      degraded_fallback_used: options.degradedFallbackUsed ?? false,
      correlation_id: options.correlationId,
      message,
    };
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface LruReadCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Bounded O(1) Map-based LRU read cache with per-entry TTL (defaults to 60s [SES-1]).
 */
export class LruReadCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: LruReadCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? SES1_READ_CACHE_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? 10_000);
    this.now = options.now ?? Date.now;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    if (this.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Promote to most-recently-used in O(1)
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMsOverride?: number): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    const ttl = ttlMsOverride ?? this.ttlMs;
    this.store.set(key, {
      value,
      expiresAt: this.now() + ttl,
    });
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.store.delete(oldestKey);
    }
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}

interface ParsedTuple {
  resourceType: string;
  resourceId: string;
  relation: string;
  subjectType: string;
  subjectId: string;
  subjectRelation?: string;
}

// IDs are opaque. Never split them on SpiceDB's display delimiters. Keeping
// the resource prefix separate allows bounded adjacency scans without decoding
// every unrelated subject in a standalone tenant's graph.
const tuplePrefix = (resourceType: string, resourceId: string, relation: string) =>
  JSON.stringify([resourceType, resourceId, relation]) + ":";

const encodeTuple = (tuple: ParsedTuple): string =>
  tuplePrefix(tuple.resourceType, tuple.resourceId, tuple.relation) +
  JSON.stringify([tuple.subjectType, tuple.subjectId, tuple.subjectRelation ?? null]);

/**
 * Deterministic L1 standalone local RBAC/ReBAC evaluator ([SES-5]) mirroring
 * `authzed/schema.zed` semantics with strict per-tenant isolation.
 */
export class StandaloneLocalRbacEvaluator {
  private readonly tenantTuples = new Map<string, Set<string>>();

  restore(tenantId: string, tuples: readonly string[]): void {
    this.tenantTuples.set(tenantId, new Set(tuples));
  }

  private getOrCreateTenantSet(tenantId: string): Set<string> {
    let set = this.tenantTuples.get(tenantId);
    if (!set) {
      set = new Set<string>();
      this.tenantTuples.set(tenantId, set);
    }
    return set;
  }

  grantRole(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    relation: string,
    subjectType: string,
    subjectId: string,
    subjectRelation?: string
  ): void {
    const set = this.getOrCreateTenantSet(tenantId);
    set.add(
      encodeTuple({
        resourceType,
        resourceId,
        relation,
        subjectType,
        subjectId,
        subjectRelation,
      })
    );
  }

  revokeRole(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    relation: string,
    subjectType: string,
    subjectId: string,
    subjectRelation?: string
  ): boolean {
    const set = this.tenantTuples.get(tenantId);
    if (!set) return false;
    return set.delete(
      encodeTuple({
        resourceType,
        resourceId,
        relation,
        subjectType,
        subjectId,
        subjectRelation,
      })
    );
  }

  applyMutations(tenantId: string, updates: ReadonlyArray<Own19RelationshipMutation>): number {
    const set = this.getOrCreateTenantSet(tenantId);
    let applied = 0;
    for (const update of updates) {
      const { relationship } = update;
      const encoded = encodeTuple({
        resourceType: relationship.resource.objectType,
        resourceId: relationship.resource.objectId,
        relation: relationship.relation,
        subjectType: relationship.subject.objectType,
        subjectId: relationship.subject.objectId,
        subjectRelation: relationship.subject.relation,
      });
      if (update.operation === "touch") {
        set.add(encoded);
        applied += 1;
      } else if (update.operation === "delete") {
        set.delete(encoded);
        applied += 1;
      }
    }
    return applied;
  }

  listTuples(tenantId: string): ReadonlyArray<string> {
    const set = this.tenantTuples.get(tenantId);
    return set ? Array.from(set) : [];
  }

  clearTenant(tenantId: string): void {
    this.tenantTuples.delete(tenantId);
  }

  checkPermission(
    tenantId: string,
    check: Pick<Own19PermissionCheckPayload, "permission" | "resource" | "subject">
  ): boolean {
    const visited = new Set<string>();
    return this.evaluate(
      tenantId,
      check.resource.objectType,
      check.resource.objectId,
      check.permission,
      check.subject.objectType,
      check.subject.objectId,
      visited
    );
  }

  private hasDirectTuple(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    relation: string,
    subjectType: string,
    subjectId: string,
    subjectRelation?: string
  ): boolean {
    const set = this.tenantTuples.get(tenantId);
    if (!set) return false;
    return set.has(
      encodeTuple({
        resourceType,
        resourceId,
        relation,
        subjectType,
        subjectId,
        subjectRelation,
      })
    );
  }

  private getRelatedSubjects(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    relation: string
  ): Array<{ objectType: string; objectId: string; relation?: string }> {
    const set = this.tenantTuples.get(tenantId);
    if (!set) return [];
    const prefix = tuplePrefix(resourceType, resourceId, relation);
    const results: Array<{ objectType: string; objectId: string; relation?: string }> = [];
    for (const raw of set) {
      if (!raw.startsWith(prefix)) continue;
      const subject: unknown = JSON.parse(raw.slice(prefix.length));
      if (
        !Array.isArray(subject) ||
        subject.length !== 3 ||
        typeof subject[0] !== "string" ||
        typeof subject[1] !== "string" ||
        (subject[2] !== null && typeof subject[2] !== "string")
      ) {
        throw new Error("Invalid stored relationship");
      }
      results.push({ objectType: subject[0], objectId: subject[1], relation: subject[2] ?? undefined });
    }
    return results;
  }

  private evaluate(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const visitKey = JSON.stringify([resourceType, resourceId, permission, subjectType, subjectId]);
    if (visited.has(visitKey)) {
      return false;
    }
    visited.add(visitKey);

    try {
      switch (resourceType) {
        case "organization":
          return this.evaluateOrganization(tenantId, resourceId, permission, subjectType, subjectId);
        case "team":
          return this.evaluateTeam(tenantId, resourceId, permission, subjectType, subjectId, visited);
        case "workspace":
          return this.evaluateWorkspace(tenantId, resourceId, permission, subjectType, subjectId, visited);
        case "feedback_directory":
        case "feedback_directory_assignment":
          return this.evaluateDirectory(
            tenantId,
            resourceType,
            resourceId,
            permission,
            subjectType,
            subjectId,
            visited
          );
        case "survey":
          return this.evaluateSurvey(tenantId, resourceId, permission, subjectType, subjectId, visited);
        case "response":
          return this.evaluateResponse(tenantId, resourceId, permission, subjectType, subjectId, visited);
        case "dashboard":
          return this.evaluateDashboard(tenantId, resourceId, permission, subjectType, subjectId, visited);
        case "api_key":
          return this.evaluateApiKey(tenantId, resourceId, permission, subjectType, subjectId, visited);
        default:
          return this.hasDirectTuple(tenantId, resourceType, resourceId, permission, subjectType, subjectId);
      }
    } finally {
      visited.delete(visitKey);
    }
  }

  private evaluateOrganization(
    tenantId: string,
    orgId: string,
    permission: string,
    subjectType: string,
    subjectId: string
  ): boolean {
    const has = (rel: string): boolean => {
      const requiredType =
        rel === "mcp_grant"
          ? "mcp_grant"
          : rel === "api_key_reader" || rel === "api_key_writer"
            ? "api_key"
            : "user";
      return (
        subjectType === requiredType &&
        this.hasDirectTuple(tenantId, "organization", orgId, rel, subjectType, subjectId)
      );
    };

    switch (permission) {
      case "owner":
      case "manager":
      case "member":
      case "billing":
      case "dashboard_viewer":
      case "api_key_reader":
      case "api_key_writer":
      case "mcp_grant":
      case "mcp_reach":
        return permission === "mcp_reach" ? has("mcp_grant") : has(permission);
      case "read":
        return (
          has("owner") ||
          has("manager") ||
          has("member") ||
          has("billing") ||
          has("api_key_reader") ||
          has("api_key_writer")
        );
      case "write":
        return has("owner");
      case "manage":
        return has("owner") || has("manager");
      case "manage_billing":
        return has("owner") || has("manager") || has("billing");
      case "read_access":
        return (
          has("owner") || has("manager") || has("member") || has("api_key_reader") || has("api_key_writer")
        );
      case "manage_access":
        return has("owner") || has("manager") || has("api_key_writer");
      case "manage_api_keys":
        return has("owner") || has("manager");
      case "product_member":
        return has("owner") || has("manager") || has("member");
      case "dashboard_member":
        return has("owner") || has("manager") || has("member") || has("dashboard_viewer");
      default:
        return has(permission);
    }
  }

  private evaluateTeam(
    tenantId: string,
    teamId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const has = (rel: string): boolean =>
      subjectType === "user" && this.hasDirectTuple(tenantId, "team", teamId, rel, subjectType, subjectId);
    const orgs = this.getRelatedSubjects(tenantId, "team", teamId, "organization").filter(
      (s) => s.objectType === "organization" && !s.relation
    );

    const anyOrg = (orgPerm: string): boolean =>
      orgs.some((org) =>
        this.evaluate(tenantId, "organization", org.objectId, orgPerm, subjectType, subjectId, visited)
      );

    const isOrgProductMember = (): boolean => anyOrg("product_member");
    const isOrgDashboardMember = (): boolean => anyOrg("dashboard_member");

    switch (permission) {
      case "admin":
      case "contributor":
        return has(permission);
      case "member":
        return (has("admin") || has("contributor")) && isOrgProductMember();
      case "dashboard_member":
        return (has("admin") || has("contributor")) && isOrgDashboardMember();
      case "read":
        return (
          this.evaluate(tenantId, "team", teamId, "member", subjectType, subjectId, visited) ||
          anyOrg("read_access")
        );
      case "manage":
        return (has("admin") && isOrgProductMember()) || anyOrg("manage_access");
      case "delete":
        return anyOrg("manage_access");
      case "mcp_reach":
        return anyOrg("mcp_reach");
      default:
        return has(permission);
    }
  }

  private evaluateWorkspace(
    tenantId: string,
    workspaceId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const has = (rel: string): boolean =>
      subjectType === (rel === "mcp_grant" ? "mcp_grant" : "api_key") &&
      this.hasDirectTuple(tenantId, "workspace", workspaceId, rel, subjectType, subjectId);
    const orgs = this.getRelatedSubjects(tenantId, "workspace", workspaceId, "organization").filter(
      (s) => s.objectType === "organization" && !s.relation
    );
    const anyOrg = (orgPerm: string): boolean =>
      orgs.some((org) =>
        this.evaluate(tenantId, "organization", org.objectId, orgPerm, subjectType, subjectId, visited)
      );

    const anyTeam = (wsRel: string, teamPerm: string): boolean => {
      const teams = this.getRelatedSubjects(tenantId, "workspace", workspaceId, wsRel).filter(
        (s) => s.objectType === "team" && s.relation === "member"
      );
      return teams.some((team) =>
        this.evaluate(tenantId, "team", team.objectId, teamPerm, subjectType, subjectId, visited)
      );
    };

    switch (permission) {
      case "administer":
        return anyOrg("manage");
      case "manage":
        return has("manager") || anyTeam("manager_team", "member") || anyOrg("manage");
      case "write":
        return (
          has("writer") ||
          anyTeam("writer_team", "member") ||
          this.evaluate(tenantId, "workspace", workspaceId, "manage", subjectType, subjectId, visited)
        );
      case "read":
        return (
          has("reader") ||
          anyTeam("reader_team", "member") ||
          this.evaluate(tenantId, "workspace", workspaceId, "write", subjectType, subjectId, visited)
        );
      case "dashboard_read":
        return (
          this.evaluate(tenantId, "workspace", workspaceId, "read", subjectType, subjectId, visited) ||
          anyTeam("reader_team", "dashboard_member") ||
          anyTeam("writer_team", "dashboard_member") ||
          anyTeam("manager_team", "dashboard_member")
        );
      case "share":
        return this.evaluate(tenantId, "workspace", workspaceId, "manage", subjectType, subjectId, visited);
      case "mcp_reach":
        return has("mcp_grant") || anyOrg("mcp_reach");
      default:
        return has(permission);
    }
  }

  // Match authzed/schema.zed. Traversal from an assignment back to a
  // directory may only ask for administrator, never for the assignment again.
  private evaluateDirectory(
    tenantId: string,
    resourceType: "feedback_directory" | "feedback_directory_assignment",
    resourceId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const via = (relation: string, target: string, required: string) =>
      this.getRelatedSubjects(tenantId, resourceType, resourceId, relation).some(
        (edge) =>
          edge.objectType === target &&
          !edge.relation &&
          this.evaluate(tenantId, target, edge.objectId, required, subjectType, subjectId, visited)
      );
    const delegated = permission === "read" || permission === "write" || permission === "manage";
    if (resourceType === "feedback_directory_assignment") {
      if (permission === "mcp_reach" || permission === "dashboard_read")
        return via("workspace", "workspace", permission);
      return (
        delegated &&
        (via("directory", "feedback_directory", "administrator") || via("workspace", "workspace", permission))
      );
    }
    if (permission === "administrator") return via("organization", "organization", "manage");
    if (permission === "mcp_reach")
      return (
        via("organization", "organization", permission) ||
        via("assignment", "feedback_directory_assignment", permission)
      );
    return (
      delegated &&
      (via("organization", "organization", "manage") ||
        via("assignment", "feedback_directory_assignment", permission))
    );
  }

  private evaluateSurvey(
    tenantId: string,
    surveyId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const has = (rel: string): boolean =>
      subjectType === "user" &&
      this.hasDirectTuple(tenantId, "survey", surveyId, rel, subjectType, subjectId);

    const anyWs = (rel: string, wsPerm: string): boolean => {
      const workspaces = this.getRelatedSubjects(tenantId, "survey", surveyId, rel).filter(
        (s) => s.objectType === "workspace" && !s.relation
      );
      return workspaces.some((ws) =>
        this.evaluate(tenantId, "workspace", ws.objectId, wsPerm, subjectType, subjectId, visited)
      );
    };

    switch (permission) {
      case "read":
      case "response_read":
      case "response_export":
        return anyWs("workspace", "read");
      case "write":
      case "delete":
      case "publish":
        return anyWs("workspace", "write");
      case "manage":
        return anyWs("workspace", "manage");
      case "read_v2":
      case "response_read_v2":
      case "response_export_v2":
        return (
          anyWs("shared_workspace", "read") ||
          (has("private_owner") && anyWs("workspace", "read")) ||
          anyWs("workspace", "administer")
        );
      case "write_v2":
      case "delete_v2":
      case "publish_v2":
        return (
          anyWs("shared_workspace", "write") ||
          (has("private_owner") && anyWs("workspace", "write")) ||
          anyWs("workspace", "administer")
        );
      case "manage_v2":
        return (
          anyWs("shared_workspace", "manage") ||
          (has("private_owner") && anyWs("workspace", "manage")) ||
          anyWs("workspace", "administer")
        );
      case "change_visibility":
        return (has("owner") && anyWs("workspace", "read")) || anyWs("workspace", "administer");
      case "mcp_reach":
        return anyWs("workspace", "mcp_reach");
      default:
        return has(permission);
    }
  }

  private evaluateResponse(
    tenantId: string,
    responseId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const anySurvey = (surveyPerm: string): boolean => {
      const surveys = this.getRelatedSubjects(tenantId, "response", responseId, "survey").filter(
        (s) => s.objectType === "survey" && !s.relation
      );
      return surveys.some((s) =>
        this.evaluate(tenantId, "survey", s.objectId, surveyPerm, subjectType, subjectId, visited)
      );
    };

    switch (permission) {
      case "read":
        return anySurvey("response_read");
      case "write":
        return anySurvey("write");
      case "manage":
        return anySurvey("manage");
      case "export":
        return anySurvey("response_export");
      case "read_v2":
        return anySurvey("response_read_v2");
      case "write_v2":
        return anySurvey("write_v2");
      case "manage_v2":
        return anySurvey("manage_v2");
      case "export_v2":
        return anySurvey("response_export_v2");
      case "mcp_reach":
        return anySurvey("mcp_reach");
      default:
        return this.hasDirectTuple(tenantId, "response", responseId, permission, subjectType, subjectId);
    }
  }

  private evaluateDashboard(
    tenantId: string,
    dashboardId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const anyWs = (wsPerm: string): boolean => {
      const workspaces = this.getRelatedSubjects(tenantId, "dashboard", dashboardId, "workspace").filter(
        (s) => s.objectType === "workspace" && !s.relation
      );
      return workspaces.some((ws) =>
        this.evaluate(tenantId, "workspace", ws.objectId, wsPerm, subjectType, subjectId, visited)
      );
    };

    switch (permission) {
      case "read":
        return anyWs("dashboard_read");
      case "write":
        return anyWs("write");
      case "mcp_reach":
        return anyWs("mcp_reach");
      default:
        return this.hasDirectTuple(tenantId, "dashboard", dashboardId, permission, subjectType, subjectId);
    }
  }

  private evaluateApiKey(
    tenantId: string,
    apiKeyId: string,
    permission: string,
    subjectType: string,
    subjectId: string,
    visited: Set<string>
  ): boolean {
    const orgs = this.getRelatedSubjects(tenantId, "api_key", apiKeyId, "organization").filter(
      (s) => s.objectType === "organization" && !s.relation
    );
    const anyOrg = (orgPerm: string): boolean =>
      orgs.some((org) =>
        this.evaluate(tenantId, "organization", org.objectId, orgPerm, subjectType, subjectId, visited)
      );

    switch (permission) {
      case "read":
      case "manage":
        return anyOrg("manage_api_keys");
      case "mcp_reach":
        return anyOrg("mcp_reach");
      default:
        return this.hasDirectTuple(tenantId, "api_key", apiKeyId, permission, subjectType, subjectId);
    }
  }
}

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  windowMs?: number;
  healthProbeIntervalMs?: number;
  now?: () => number;
}

/**
 * [SES-2] Rolling-window circuit breaker: opens after `failureThreshold` (5) failures
 * in `windowMs` (30s) and probes after `healthProbeIntervalMs` (15s).
 */
export class CircuitBreaker {
  private state: CircuitBreakerState = "CLOSED";
  private failureTimestamps: number[] = [];
  private openedAt: number | null = null;
  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly healthProbeIntervalMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? SES2_CIRCUIT_BREAKER.failureThreshold;
    this.windowMs = options.windowMs ?? SES2_CIRCUIT_BREAKER.windowMs;
    this.healthProbeIntervalMs = options.healthProbeIntervalMs ?? SES2_CIRCUIT_BREAKER.healthProbeIntervalMs;
    this.now = options.now ?? Date.now;
  }

  getState(): CircuitBreakerState {
    if (
      this.state === "OPEN" &&
      this.openedAt !== null &&
      this.now() - this.openedAt >= this.healthProbeIntervalMs
    ) {
      return "HALF_OPEN";
    }
    return this.state;
  }

  canExecute(): boolean {
    if (this.state === "CLOSED") {
      return true;
    }
    if (this.state === "OPEN") {
      if (this.openedAt !== null && this.now() - this.openedAt >= this.healthProbeIntervalMs) {
        this.state = "HALF_OPEN";
        return true;
      }
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    this.state = "CLOSED";
    this.failureTimestamps = [];
    this.openedAt = null;
  }

  recordFailure(): void {
    const current = this.now();
    const cutoff = current - this.windowMs;
    this.failureTimestamps = this.failureTimestamps.filter((ts) => ts >= cutoff);
    this.failureTimestamps.push(current);

    if (this.state === "HALF_OPEN" || this.failureTimestamps.length >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = current;
    }
  }

  getFailureCount(): number {
    const cutoff = this.now() - this.windowMs;
    this.failureTimestamps = this.failureTimestamps.filter((ts) => ts >= cutoff);
    return this.failureTimestamps.length;
  }

  getOpenedAt(): number | null {
    return this.openedAt;
  }

  reset(): void {
    this.state = "CLOSED";
    this.failureTimestamps = [];
    this.openedAt = null;
  }
}

export interface SharedAuthzedRebacAdapterTimeouts {
  connect: number;
  sync: number;
  mediaPdf: number;
}

export interface LocalGraph {
  check(
    tenantId: string,
    check: Own19PermissionCheckPayload
  ): Promise<{ allowed: boolean; zedToken: string }>;
  write(
    tenantId: string,
    updates: ReadonlyArray<Own19RelationshipMutation>
  ): Promise<{ writtenCount: number; zedToken: string }>;
}

export interface SharedAuthzedRebacAdapterOptions {
  localGraph?: LocalGraph;
  authzedClient?: AuthzedClientLike | null;
  standaloneLocalOnly?: boolean;
  allowReadFallback?: boolean;
  timeouts?: Partial<SharedAuthzedRebacAdapterTimeouts>;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  readCacheTtlMs?: number;
  readCacheMaxEntries?: number;
  circuitBreaker?: CircuitBreaker;
  localEvaluator?: StandaloneLocalRbacEvaluator;
  healthProbe?: () => Promise<boolean>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const RETRYABLE_GRPC_NUMERIC_CODES = new Set<number>([
  4, // DEADLINE_EXCEEDED
  8, // RESOURCE_EXHAUSTED
  10, // ABORTED
  14, // UNAVAILABLE
]);

const RETRYABLE_STRING_CODES = new Set<string>([
  "UNAVAILABLE",
  "DEADLINE_EXCEEDED",
  "RESOURCE_EXHAUSTED",
  "ABORTED",
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "authzed_unavailable",
  "authzed_timeout",
  "authzed_overloaded",
  "authzed_aborted",
]);

class AdapterTimeoutError extends Error {
  readonly retryable = true;
  readonly code = "DEADLINE_EXCEEDED";

  constructor(operation: string, timeoutMs: number) {
    super(`Authzed/SpiceDB operation "${operation}" timed out after ${timeoutMs}ms`);
    this.name = "AdapterTimeoutError";
  }
}

const getErrorHttpStatus = (error: object): number | undefined => {
  if ("httpStatus" in error && typeof error.httpStatus === "number") {
    return error.httpStatus;
  }
  if ("status" in error && typeof error.status === "number") {
    return error.status;
  }
  if ("statusCode" in error && typeof error.statusCode === "number") {
    return error.statusCode;
  }
  return undefined;
};

const isRetryableProviderError = (error: unknown): boolean => {
  if (error instanceof AdapterTimeoutError) {
    return true;
  }
  if (typeof error !== "object" || error === null) {
    return false;
  }
  if ("retryable" in error && typeof error.retryable === "boolean") {
    return error.retryable;
  }
  const status = getErrorHttpStatus(error);
  if (status !== undefined && (status === 429 || (status >= 500 && status <= 599))) {
    return true;
  }
  if (
    "grpcStatus" in error &&
    typeof error.grpcStatus === "number" &&
    RETRYABLE_GRPC_NUMERIC_CODES.has(error.grpcStatus)
  ) {
    return true;
  }
  if ("code" in error) {
    if (typeof error.code === "number" && RETRYABLE_GRPC_NUMERIC_CODES.has(error.code)) {
      return true;
    }
    if (typeof error.code === "string" && RETRYABLE_STRING_CODES.has(error.code)) {
      return true;
    }
  }
  return false;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Production & L1 Standalone Authzed/SpiceDB ReBAC adapter implementing
 * [SES-1] fail-closed writes + 60s read cache, [SES-2] timeouts/retries/circuit-breaker,
 * monotonic per-tenant ZedToken tracking, and OpenMLS no-downgrade room registry.
 */
export class SharedAuthzedRebacAdapter implements SharedRebacAdapterPort {
  readonly readCache: LruReadCache<{ allowed: boolean; zedToken: string }>;
  readonly localEvaluator: StandaloneLocalRbacEvaluator;
  readonly circuitBreaker: CircuitBreaker;

  private readonly authzedClient: AuthzedClientLike | null;
  private readonly standaloneLocalOnly: boolean;
  private readonly localGraph?: LocalGraph;
  private lastGeneration: number | null = null;
  private readonly allowReadFallback: boolean;
  private readonly timeouts: SharedAuthzedRebacAdapterTimeouts;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly healthProbe?: () => Promise<boolean>;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  private readonly tenantTokens = new Map<string, { seq: number; token: string }>();
  private readonly e2eeRooms = new Map<string, Map<string, OpenMlsRoomMetadata>>();

  constructor(options: SharedAuthzedRebacAdapterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
    this.authzedClient = options.authzedClient ?? null;
    this.localGraph = options.localGraph;
    this.standaloneLocalOnly = options.standaloneLocalOnly ?? false;
    this.allowReadFallback = options.allowReadFallback ?? true;
    this.timeouts = {
      connect: options.timeouts?.connect ?? SES2_TIMEOUTS_MS.connect,
      sync: options.timeouts?.sync ?? SES2_TIMEOUTS_MS.sync,
      mediaPdf: options.timeouts?.mediaPdf ?? SES2_TIMEOUTS_MS.mediaPdf,
    };
    this.maxRetries = Math.max(0, options.maxRetries ?? SES2_RETRY_MAX_ATTEMPTS);
    this.baseBackoffMs = Math.max(0, options.baseBackoffMs ?? 50);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 1_000);
    this.readCache = new LruReadCache<{ allowed: boolean; zedToken: string }>({
      ttlMs: options.readCacheTtlMs ?? SES1_READ_CACHE_TTL_MS,
      maxEntries: options.readCacheMaxEntries ?? 10_000,
      now: this.now,
    });
    this.localEvaluator = options.localEvaluator ?? new StandaloneLocalRbacEvaluator();
    this.circuitBreaker =
      options.circuitBreaker ??
      new CircuitBreaker({
        now: this.now,
      });
    this.healthProbe = options.healthProbe;
  }

  getLatestZedToken(tenantId: string): string {
    return this.tenantTokens.get(tenantId)?.token ?? "zt_0";
  }

  private advanceZedToken(tenantId: string, remoteToken?: string): string {
    const current = this.tenantTokens.get(tenantId) ?? { seq: 0, token: "zt_0" };
    const nextSeq = current.seq + 1;
    const token = remoteToken && remoteToken.length > 0 ? remoteToken : `zt_${nextSeq}`;
    this.tenantTokens.set(tenantId, { seq: nextSeq, token });
    return token;
  }

  private buildCacheKey(tenantId: string, check: Own19PermissionCheckPayload): string {
    const subjectRel = check.subject.relation ?? "";
    const zedToken = check.zedToken ?? this.getLatestZedToken(tenantId);
    return (
      JSON.stringify(tenantId) +
      ":" +
      JSON.stringify([
        check.resource.objectType,
        check.resource.objectId,
        check.permission,
        check.subject.objectType,
        check.subject.objectId,
        subjectRel,
        check.consistency,
        zedToken,
      ])
    );
  }

  private async runWithTimeout<T>(operation: string, timeoutMs: number, fn: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race<T>([
        fn(),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new AdapterTimeoutError(operation, timeoutMs));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private async executeWithRetry<T>(operation: string, timeoutMs: number, fn: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    const totalAttempts = this.maxRetries + 1;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        return await this.runWithTimeout(operation, timeoutMs, fn);
      } catch (error) {
        lastError = error;
        const canRetry = attempt < this.maxRetries && isRetryableProviderError(error);
        if (!canRetry) {
          throw error;
        }
        const exponential = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** attempt);
        const jitterFactor = 0.5 + this.random() * 0.5;
        const backoffMs = Math.round(exponential * jitterFactor);
        if (backoffMs > 0) {
          await this.sleep(backoffMs);
        }
      }
    }

    throw lastError;
  }

  async checkPermission(input: {
    tenantId: string;
    check: Own19PermissionCheckPayload;
    correlationId: string;
  }): Promise<CheckPermissionAdapterResult> {
    const { tenantId, check, correlationId } = input;
    if (this.standaloneLocalOnly && this.localGraph && !this.authzedClient) {
      const decision = await this.localGraph.check(tenantId, check);
      return { ...decision, cached: false, degradedFallbackUsed: false };
    }
    const generation = this.authzedClient?.cacheGeneration?.();
    if (generation !== undefined && generation !== this.lastGeneration) {
      this.readCache.clear();
      this.lastGeneration = generation;
    }
    const bypassCache =
      generation === null || Boolean(check.consistency && check.consistency !== "minimize_latency");
    const cacheKey = this.buildCacheKey(tenantId, check);

    if (!bypassCache) {
      const cached = this.readCache.get(cacheKey);
      if (cached !== undefined) {
        return {
          allowed: cached.allowed,
          zedToken: cached.zedToken,
          cached: true,
          degradedFallbackUsed: false,
        };
      }
    }

    if (this.authzedClient) {
      if (this.circuitBreaker.canExecute()) {
        try {
          const remoteResult = await this.executeWithRetry("checkPermission", this.timeouts.sync, () =>
            this.authzedClient!.checkPermission({
              ...check,
              resource: scopedReference(tenantId, check.resource),
              subject: scopedReference(tenantId, check.subject),
            })
          );
          this.circuitBreaker.recordSuccess();
          const zedToken =
            remoteResult.zedToken && remoteResult.zedToken.length > 0
              ? remoteResult.zedToken
              : this.getLatestZedToken(tenantId);

          // A revocation may arrive while the permission RPC is in flight.
          if (!bypassCache && this.authzedClient.cacheGeneration?.() === generation) {
            this.readCache.set(cacheKey, { allowed: remoteResult.allowed, zedToken });
          }

          return {
            allowed: remoteResult.allowed,
            zedToken,
            cached: false,
            degradedFallbackUsed: false,
          };
        } catch (error) {
          this.circuitBreaker.recordFailure();
          if (!this.allowReadFallback) {
            throw new Own19ProviderUnavailableError({
              correlationId,
              retryable: isRetryableProviderError(error),
              degradedFallbackUsed: false,
              cause: error,
            });
          }
          const allowed = false;
          return {
            allowed,
            zedToken: this.getLatestZedToken(tenantId),
            cached: false,
            degradedFallbackUsed: true,
            providerCode: OWN19_PROVIDER_UNAVAILABLE_CODE,
          };
        }
      }

      // Circuit is OPEN: deterministic < 500ms offline fallback or fail-closed error
      if (!this.allowReadFallback) {
        throw new Own19ProviderUnavailableError({
          correlationId,
          retryable: true,
          degradedFallbackUsed: false,
          message: "Authzed/SpiceDB circuit breaker is OPEN",
        });
      }
      const allowed = false;
      return {
        allowed,
        zedToken: this.getLatestZedToken(tenantId),
        cached: false,
        degradedFallbackUsed: true,
        providerCode: OWN19_PROVIDER_UNAVAILABLE_CODE,
      };
    }

    // Standalone L1 mode (no remote client)
    if (!this.standaloneLocalOnly && !this.allowReadFallback) {
      throw new Own19ProviderUnavailableError({
        correlationId,
        retryable: true,
        degradedFallbackUsed: false,
        message: "Authzed/SpiceDB client is not configured",
      });
    }

    const allowed = this.standaloneLocalOnly && this.localEvaluator.checkPermission(tenantId, check);
    const zedToken = this.getLatestZedToken(tenantId);
    if (!bypassCache) {
      this.readCache.set(cacheKey, { allowed, zedToken });
    }

    if (this.standaloneLocalOnly) {
      return {
        allowed,
        zedToken,
        cached: false,
        degradedFallbackUsed: false,
      };
    }

    return {
      allowed,
      zedToken,
      cached: false,
      degradedFallbackUsed: true,
      providerCode: OWN19_PROVIDER_UNAVAILABLE_CODE,
    };
  }

  async writeRelationships(input: {
    tenantId: string;
    updates: ReadonlyArray<Own19RelationshipMutation>;
    correlationId: string;
  }): Promise<WriteRelationshipsAdapterResult> {
    const { tenantId, updates, correlationId } = input;

    // [SES-1] Fail-closed writes whenever a remote client is configured
    if (this.authzedClient) {
      if (!this.circuitBreaker.canExecute()) {
        throw new Own19ProviderUnavailableError({
          correlationId,
          retryable: true,
          degradedFallbackUsed: false,
          message: "Authzed/SpiceDB circuit breaker is OPEN; writes fail closed",
        });
      }

      const clientUpdates = updates.map((u) => ({
        operation: u.operation,
        relationship: {
          relation: u.relationship.relation,
          resource: scopedReference(tenantId, u.relationship.resource),
          subject: scopedReference(tenantId, u.relationship.subject),
        },
      }));

      try {
        const writeResult = await this.executeWithRetry("writeRelationships", this.timeouts.sync, () =>
          this.authzedClient!.writeRelationships(clientUpdates, {
            deadline: this.now() + this.timeouts.sync,
          })
        );
        this.circuitBreaker.recordSuccess();
        const writtenCount = updates.length;
        const writtenAt =
          writeResult && typeof writeResult === "object" && "writtenAt" in writeResult
            ? writeResult.writtenAt
            : undefined;
        const zedToken = this.advanceZedToken(tenantId, writtenAt);
        this.readCache.invalidatePrefix(JSON.stringify(tenantId) + ":");
        return {
          zedToken,
          writtenCount,
          degradedFallbackUsed: false,
        };
      } catch (error) {
        this.circuitBreaker.recordFailure();
        throw new Own19ProviderUnavailableError({
          correlationId,
          retryable: true,
          degradedFallbackUsed: false,
          cause: error,
        });
      }
    }

    // Explicit L1 standalone local write path
    if (this.standaloneLocalOnly) {
      if (this.localGraph) {
        const committed = await this.localGraph.write(tenantId, updates);
        return { ...committed, degradedFallbackUsed: false };
      }
      const writtenCount = this.localEvaluator.applyMutations(tenantId, updates);
      const zedToken = this.advanceZedToken(tenantId);
      this.readCache.invalidatePrefix(JSON.stringify(tenantId) + ":");
      return {
        zedToken,
        writtenCount,
        degradedFallbackUsed: false,
      };
    }

    // Fail-closed when neither remote client nor standalone mode is enabled
    throw new Own19ProviderUnavailableError({
      correlationId,
      retryable: true,
      degradedFallbackUsed: false,
      message: "Authzed/SpiceDB client is unavailable; writes fail closed",
    });
  }

  async validateE2eeRoom(input: {
    tenantId: string;
    room: OpenMlsRoomMetadata;
    correlationId: string;
  }): Promise<OpenMlsValidationResult> {
    const { tenantId, room } = input;
    let tenantRooms = this.e2eeRooms.get(tenantId);
    if (!tenantRooms) {
      tenantRooms = new Map<string, OpenMlsRoomMetadata>();
      this.e2eeRooms.set(tenantId, tenantRooms);
    }

    const existing = tenantRooms.get(room.roomId);
    // Throws OpenMlsDowngradeError on any downgrade or epoch regression
    const validation = validateOpenMlsNoDowngrade(room, existing);
    tenantRooms.set(room.roomId, { ...room });
    return validation;
  }

  getRegisteredE2eeRoom(tenantId: string, roomId: string): OpenMlsRoomMetadata | undefined {
    return this.e2eeRooms.get(tenantId)?.get(roomId);
  }

  async probeHealth(_correlationId = "health_probe"): Promise<HealthProbeAdapterResult> {
    const startedAt = this.now();

    if (this.healthProbe) {
      try {
        const ok = await this.runWithTimeout("probeHealth", this.timeouts.connect, this.healthProbe);
        const latencyMs = Math.max(0, this.now() - startedAt);
        if (ok) {
          this.circuitBreaker.recordSuccess();
          return {
            healthy: true,
            circuitState: this.circuitBreaker.getState(),
            latencyMs,
            degradedFallbackUsed: false,
          };
        }
        this.circuitBreaker.recordFailure();
        return {
          healthy: false,
          circuitState: this.circuitBreaker.getState(),
          latencyMs,
          degradedFallbackUsed: true,
        };
      } catch {
        this.circuitBreaker.recordFailure();
        return {
          healthy: false,
          circuitState: this.circuitBreaker.getState(),
          latencyMs: Math.max(0, this.now() - startedAt),
          degradedFallbackUsed: true,
        };
      }
    }

    if (this.authzedClient?.readSchema) {
      try {
        await this.runWithTimeout("readSchema", this.timeouts.connect, () =>
          this.authzedClient!.readSchema!()
        );
        this.circuitBreaker.recordSuccess();
        return {
          healthy: true,
          circuitState: this.circuitBreaker.getState(),
          latencyMs: Math.max(0, this.now() - startedAt),
          degradedFallbackUsed: false,
        };
      } catch {
        this.circuitBreaker.recordFailure();
        return {
          healthy: false,
          circuitState: this.circuitBreaker.getState(),
          latencyMs: Math.max(0, this.now() - startedAt),
          degradedFallbackUsed: true,
        };
      }
    }

    if (this.standaloneLocalOnly) {
      return {
        healthy: true,
        circuitState: this.circuitBreaker.getState(),
        latencyMs: Math.max(0, this.now() - startedAt),
        degradedFallbackUsed: false,
      };
    }

    return {
      healthy: false,
      circuitState: this.circuitBreaker.getState(),
      latencyMs: Math.max(0, this.now() - startedAt),
      degradedFallbackUsed: true,
    };
  }
}

// A caller cannot address another tenant's graph or an application-owned object by guessing its ID.
// Include both fields in a structured tuple so delimiters inside an ID never collapse two tuples.
function scopedReference<T extends { objectId: string }>(tenantId: string, reference: T) {
  const digest = createHash("sha256")
    .update(JSON.stringify([tenantId, reference.objectId]))
    .digest("hex");
  return { ...reference, objectId: "fmg_" + digest };
}
