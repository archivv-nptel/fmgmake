import {
  type AssignmentFilter,
  type ExperimentAssignmentRecord,
  type FeatureFlagDefinition,
  FlagStoreDegradedError,
  TenantIsolationError,
} from "./types";

function makeFlagKey(tenantId: string, flagKey: string): string {
  return `${tenantId}::${flagKey}`;
}

function makeAssignmentKey(
  tenantId: string,
  flagKey: string,
  experimentKey: string,
  subjectKey: string
): string {
  return `${tenantId}::${flagKey}::${experimentKey}::${subjectKey}`;
}

function matchesAssignmentFilter(
  record: ExperimentAssignmentRecord,
  tenantId: string,
  filter?: AssignmentFilter
): boolean {
  if (record.tenantId !== tenantId) {
    return false;
  }
  if (filter?.flagKey !== undefined && record.flagKey !== filter.flagKey) {
    return false;
  }
  if (filter?.experimentKey !== undefined && record.experimentKey !== filter.experimentKey) {
    return false;
  }
  if (filter?.subjectKey !== undefined && record.subjectKey !== filter.subjectKey) {
    return false;
  }
  return true;
}

export class InMemoryFlagRepository {
  private readonly flags = new Map<string, FeatureFlagDefinition>();
  private readonly assignments = new Map<string, ExperimentAssignmentRecord>();
  private degraded = false;

  setDegraded(degraded: boolean): void {
    this.degraded = degraded;
  }

  isDegraded(): boolean {
    return this.degraded;
  }

  private assertHealthy(): void {
    if (this.degraded) {
      throw new FlagStoreDegradedError();
    }
  }

  upsertFlag(flag: FeatureFlagDefinition): FeatureFlagDefinition {
    this.assertHealthy();
    const key = makeFlagKey(flag.tenantId, flag.flagKey);
    const existing = this.flags.get(key);
    if (existing !== undefined && existing.tenantId !== flag.tenantId) {
      throw new TenantIsolationError(`Cross-tenant write blocked for flag "${flag.flagKey}".`);
    }
    this.flags.set(key, flag);
    return flag;
  }

  getFlag(tenantId: string, flagKey: string): FeatureFlagDefinition | undefined {
    this.assertHealthy();
    const record = this.flags.get(makeFlagKey(tenantId, flagKey));
    if (record !== undefined && record.tenantId !== tenantId) {
      throw new TenantIsolationError(`Cross-tenant read blocked for flag "${flagKey}".`);
    }
    return record;
  }

  listFlags(tenantId: string): FeatureFlagDefinition[] {
    this.assertHealthy();
    const matched: FeatureFlagDefinition[] = [];
    for (const flag of this.flags.values()) {
      if (flag.tenantId === tenantId) {
        matched.push(flag);
      }
    }
    return matched.toSorted((left, right) => left.flagKey.localeCompare(right.flagKey));
  }

  deleteFlag(tenantId: string, flagKey: string): boolean {
    this.assertHealthy();
    return this.flags.delete(makeFlagKey(tenantId, flagKey));
  }

  recordAssignment(record: ExperimentAssignmentRecord): ExperimentAssignmentRecord {
    if (this.degraded) {
      return record;
    }
    const key = makeAssignmentKey(record.tenantId, record.flagKey, record.experimentKey, record.subjectKey);
    const existing = this.assignments.get(key);
    if (existing !== undefined) {
      return existing;
    }
    this.assignments.set(key, record);
    return record;
  }

  getAssignment(
    tenantId: string,
    flagKey: string,
    experimentKey: string,
    subjectKey: string
  ): ExperimentAssignmentRecord | undefined {
    this.assertHealthy();
    return this.assignments.get(makeAssignmentKey(tenantId, flagKey, experimentKey, subjectKey));
  }

  listAssignments(tenantId: string, filter?: AssignmentFilter): ExperimentAssignmentRecord[] {
    this.assertHealthy();
    const matched: ExperimentAssignmentRecord[] = [];
    for (const record of this.assignments.values()) {
      if (matchesAssignmentFilter(record, tenantId, filter)) {
        matched.push(record);
      }
    }
    return matched.toSorted((left, right) => left.assignedAt.localeCompare(right.assignedAt));
  }

  clear(): void {
    this.flags.clear();
    this.assignments.clear();
    this.degraded = false;
  }
}
