import type {
  CiQualitySnapshotRecord,
  CiSuiteCloudEvent,
  ContainerFixtureSpec,
  ContainerFixtureStatus,
  IdorFuzzTarget,
  RebacAction,
  RebacPrincipal,
} from "./automated_contract_load_regression_ci_suite_schema";

export class CiRunnerUnavailableError extends Error {
  readonly code = "CI_RUNNER_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "CiRunnerUnavailableError";
  }
}

export interface IdorProbeExecutionResult {
  readonly statusCode: number;
  readonly leaked: boolean;
}

export interface CiRunnerBackendPort {
  provisionFixtures(
    tenantId: string,
    fixtures: readonly ContainerFixtureSpec[]
  ): Promise<readonly ContainerFixtureStatus[]>;
  probeIdorEndpoint(attackerTenantId: string, target: IdorFuzzTarget): Promise<IdorProbeExecutionResult>;
}

export interface CiSnapshotStorePort {
  save(snapshot: CiQualitySnapshotRecord): Promise<CiQualitySnapshotRecord>;
  getById(tenantId: string, snapshotId: string): Promise<CiQualitySnapshotRecord | null>;
  listByTenant(tenantId: string, limit?: number): Promise<readonly CiQualitySnapshotRecord[]>;
}

export interface CloudEventPublisherPort {
  publish(event: CiSuiteCloudEvent): Promise<void>;
}

export interface RebacAuthorizationDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface RebacAuthorizerPort {
  authorize(
    principal: RebacPrincipal,
    action: RebacAction,
    targetTenantId: string
  ): RebacAuthorizationDecision;
}

export class InMemoryCiRunnerBackendAdapter implements CiRunnerBackendPort {
  private unavailable = false;
  private unavailableReason = "CI runner backend is temporarily unreachable";
  private simulatedLeakEndpoints: ReadonlySet<string> = new Set<string>();
  private containerCounter = 0;

  setUnavailable(isUnavailable: boolean, reason?: string): void {
    this.unavailable = isUnavailable;
    if (reason !== undefined) {
      this.unavailableReason = reason;
    }
  }

  setSimulatedLeakEndpoints(endpoints: readonly string[]): void {
    this.simulatedLeakEndpoints = new Set<string>(endpoints);
  }

  async provisionFixtures(
    tenantId: string,
    fixtures: readonly ContainerFixtureSpec[]
  ): Promise<readonly ContainerFixtureStatus[]> {
    if (this.unavailable) {
      throw new CiRunnerUnavailableError(this.unavailableReason);
    }

    const provisioned: ContainerFixtureStatus[] = [];
    for (const fixture of fixtures) {
      this.containerCounter += 1;
      const startupDurationMs = Math.min(
        Math.max(120, Math.floor(fixture.readinessTimeoutMs * 0.05)),
        fixture.readinessTimeoutMs
      );
      provisioned.push({
        name: fixture.name,
        image: fixture.image,
        containerId: `tc-${tenantId}-${fixture.name}-${this.containerCounter}`,
        healthy: fixture.isolatedNetwork,
        isolatedNetwork: fixture.isolatedNetwork,
        startupDurationMs,
        tornDown: true,
      });
    }
    return provisioned;
  }

  async probeIdorEndpoint(
    attackerTenantId: string,
    target: IdorFuzzTarget
  ): Promise<IdorProbeExecutionResult> {
    if (this.unavailable) {
      throw new CiRunnerUnavailableError(this.unavailableReason);
    }

    const isCrossTenant = attackerTenantId !== target.ownerTenantId;
    if (isCrossTenant && this.simulatedLeakEndpoints.has(target.endpoint)) {
      return { statusCode: 200, leaked: true };
    }
    return { statusCode: 403, leaked: false };
  }
}

export class InMemoryCiSnapshotStoreAdapter implements CiSnapshotStorePort {
  private readonly recordsByTenant = new Map<string, CiQualitySnapshotRecord[]>();

  async save(snapshot: CiQualitySnapshotRecord): Promise<CiQualitySnapshotRecord> {
    const existing = this.recordsByTenant.get(snapshot.tenantId) ?? [];
    const updated = [snapshot, ...existing];
    this.recordsByTenant.set(snapshot.tenantId, updated);
    return snapshot;
  }

  async getById(tenantId: string, snapshotId: string): Promise<CiQualitySnapshotRecord | null> {
    const existing = this.recordsByTenant.get(tenantId);
    if (existing === undefined) {
      return null;
    }
    const matched = existing.find((item) => item.snapshotId === snapshotId);
    return matched ?? null;
  }

  async listByTenant(tenantId: string, limit = 25): Promise<readonly CiQualitySnapshotRecord[]> {
    const existing = this.recordsByTenant.get(tenantId) ?? [];
    const safeLimit = Math.max(1, Math.min(limit, 100));
    return existing.slice(0, safeLimit);
  }

  clear(): void {
    this.recordsByTenant.clear();
  }
}

export class InMemoryCloudEventPublisherAdapter implements CloudEventPublisherPort {
  private readonly publishedEvents: CiSuiteCloudEvent[] = [];

  async publish(event: CiSuiteCloudEvent): Promise<void> {
    this.publishedEvents.push(event);
  }

  getEvents(): readonly CiSuiteCloudEvent[] {
    return [...this.publishedEvents];
  }

  clear(): void {
    this.publishedEvents.length = 0;
  }
}

/**
 * [SES-1] Strict ReBAC tenant isolation authorizer.
 * Denies any cross-tenant access (IDOR) unconditionally with 403.
 */
export class StrictRebacAuthorizerAdapter implements RebacAuthorizerPort {
  authorize(
    principal: RebacPrincipal,
    action: RebacAction,
    targetTenantId: string
  ): RebacAuthorizationDecision {
    if (principal.tenantId.trim().length === 0) {
      return {
        allowed: false,
        reason: "Principal tenantId is missing",
      };
    }

    if (principal.tenantId !== targetTenantId) {
      return {
        allowed: false,
        reason: `Cross-tenant IDOR denied: principal tenant "${principal.tenantId}" cannot access target tenant "${targetTenantId}"`,
      };
    }

    const hasDirectPermission = principal.permissions.includes(action);
    const hasAdminPermission = principal.permissions.includes("ci_suite:admin");

    if (!hasDirectPermission && !hasAdminPermission) {
      return {
        allowed: false,
        reason: `Principal "${principal.actorId}" lacks required permission "${action}"`,
      };
    }

    return { allowed: true };
  }
}
