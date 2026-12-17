import { InMemoryFlagRepository } from "./repository";
import {
  ADAPTER_TIER,
  type AssignmentFilter,
  type AttributeValue,
  CLOUDEVENT_SOURCE,
  CLOUDEVENT_TYPE,
  type CloudEventEnvelope,
  EXPERIMENT_ASSIGNMENTS_TABLE,
  type EvaluateFlagInput,
  type EvaluationAttributes,
  type EvaluationReason,
  type ExperimentAssignmentRecord,
  type ExperimentVariation,
  type FeatureFlagDefinition,
  type FlagEvaluationResult,
  FlagNotFoundError,
  FlagStoreDegradedError,
  FlagValidationError,
  type FlagValue,
  type ForcedOverride,
  LOCAL_EVAL_SLA_MS,
  MODULE_OWNER,
  MODULE_OWNERSHIP,
  type SlaSnapshot,
  TELEMETRY_CONTRACT,
  type TargetingCondition,
  type TargetingRule,
  type TenantContext,
  TenantIsolationError,
  type TenantRole,
  type UpsertFlagInput,
} from "./types";

const WRITE_ROLES: readonly TenantRole[] = ["flag_admin", "flag_editor"];
const ADMIN_ROLES: readonly TenantRole[] = ["flag_admin"];
const READ_ROLES: readonly TenantRole[] = ["flag_admin", "flag_editor", "flag_reader", "sdk_evaluator"];

function encodeUtf8(input: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function rotl32(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

export function murmurHash3_32(input: string, seed = 0): number {
  const bytes = encodeUtf8(input);
  const length = bytes.length;
  const blockCount = Math.floor(length / 4);
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let h1 = seed >>> 0;

  for (let i = 0; i < blockCount; i += 1) {
    const offset = i * 4;
    const b0 = bytes[offset] ?? 0;
    const b1 = bytes[offset + 1] ?? 0;
    const b2 = bytes[offset + 2] ?? 0;
    const b3 = bytes[offset + 3] ?? 0;
    let k1 = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
    k1 = Math.imul(k1, c1);
    k1 = rotl32(k1, 15);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
    h1 = rotl32(h1, 13);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }

  let tail = 0;
  const tailStart = blockCount * 4;
  const rem = length & 3;
  if (rem === 3) {
    tail ^= (bytes[tailStart + 2] ?? 0) << 16;
  }
  if (rem >= 2) {
    tail ^= (bytes[tailStart + 1] ?? 0) << 8;
  }
  if (rem >= 1) {
    tail ^= bytes[tailStart] ?? 0;
    tail = Math.imul(tail, c1);
    tail = rotl32(tail, 15);
    tail = Math.imul(tail, c2);
    h1 ^= tail;
  }

  h1 ^= length;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;
  return h1 >>> 0;
}

export function computeStickyBucket(
  tenantId: string,
  flagKey: string,
  subjectKey: string,
  hashSalt: string,
  hashSeed: number
): { readonly hashValue: number; readonly bucket: number } {
  const compositeKey = `${tenantId}:${flagKey}:${hashSalt}:${subjectKey}`;
  const hashValue = murmurHash3_32(compositeKey, hashSeed);
  const bucket = Number(((hashValue / 0x100000000) * 100).toFixed(4));
  return { hashValue, bucket };
}

function assertTenantContext(
  context: TenantContext,
  allowedRoles: readonly TenantRole[],
  action: string
): void {
  if (context.tenantId.trim().length === 0) {
    throw new TenantIsolationError(`Missing tenantId for action "${action}".`);
  }
  if (context.actorId.trim().length === 0) {
    throw new TenantIsolationError(`Missing actorId for action "${action}".`);
  }
  if (!allowedRoles.includes(context.role)) {
    throw new TenantIsolationError(`Role "${context.role}" is not authorized for action "${action}".`);
  }
}

function assertPercentage(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new FlagValidationError(`${label} must be between 0 and 100.`);
  }
}

function validateVariations(variations: readonly ExperimentVariation[] | undefined): void {
  if (variations === undefined || variations.length === 0) {
    return;
  }
  let totalWeight = 0;
  for (const variation of variations) {
    if (variation.key.trim().length === 0) {
      throw new FlagValidationError("Variation key must be non-empty.");
    }
    if (!Number.isFinite(variation.weight) || variation.weight < 0) {
      throw new FlagValidationError("Variation weight must be non-negative.");
    }
    totalWeight += variation.weight;
  }
  if (totalWeight <= 0) {
    throw new FlagValidationError("Total variation weight must exceed 0.");
  }
}

function compareNumbers(
  actual: AttributeValue | undefined,
  expected: AttributeValue | undefined,
  operator: "gt" | "gte" | "lt" | "lte"
): boolean {
  if (typeof actual !== "number" || typeof expected !== "number") {
    return false;
  }
  if (operator === "gt") {
    return actual > expected;
  }
  if (operator === "gte") {
    return actual >= expected;
  }
  if (operator === "lt") {
    return actual < expected;
  }
  return actual <= expected;
}

function evaluateListMembership(
  actual: AttributeValue | undefined,
  expected: AttributeValue | undefined,
  negate: boolean
): boolean {
  if (typeof actual !== "string" || !Array.isArray(expected)) {
    return false;
  }
  const included = expected.includes(actual);
  return negate ? !included : included;
}

function evaluateContains(actual: AttributeValue | undefined, expected: AttributeValue | undefined): boolean {
  if (typeof actual === "string" && typeof expected === "string") {
    return actual.includes(expected);
  }
  if (Array.isArray(actual) && typeof expected === "string") {
    return actual.includes(expected);
  }
  return false;
}

function evaluateCondition(condition: TargetingCondition, attributes: EvaluationAttributes): boolean {
  const actual = attributes[condition.attribute];
  switch (condition.operator) {
    case "exists":
      return actual !== undefined;
    case "eq":
      return actual === condition.value;
    case "neq":
      return actual !== undefined && actual !== condition.value;
    case "in":
      return evaluateListMembership(actual, condition.value, false);
    case "not_in":
      return evaluateListMembership(actual, condition.value, true);
    case "contains":
      return evaluateContains(actual, condition.value);
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return compareNumbers(actual, condition.value, condition.operator);
    default:
      return false;
  }
}

function matchesAllConditions(
  conditions: readonly TargetingCondition[],
  attributes: EvaluationAttributes
): boolean {
  for (const condition of conditions) {
    if (!evaluateCondition(condition, attributes)) {
      return false;
    }
  }
  return true;
}

function selectVariationByBucket(
  variations: readonly ExperimentVariation[],
  bucket: number,
  rolloutPercentage: number
): ExperimentVariation | undefined {
  if (variations.length === 0 || rolloutPercentage <= 0) {
    return undefined;
  }
  const totalWeight = variations.reduce((sum, item) => sum + item.weight, 0);
  const scaledPosition = (bucket / rolloutPercentage) * totalWeight;
  let cumulative = 0;
  for (const variation of variations) {
    cumulative += variation.weight;
    if (scaledPosition < cumulative) {
      return variation;
    }
  }
  return variations[variations.length - 1];
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? 0;
}

export class SlaTracker {
  private readonly samples: number[] = [];
  private breachCount = 0;

  constructor(private readonly thresholdMs = LOCAL_EVAL_SLA_MS) {}

  record(durationMs: number): boolean {
    const normalized = Number(Math.max(0, durationMs).toFixed(4));
    this.samples.push(normalized);
    const met = normalized < this.thresholdMs;
    if (!met) {
      this.breachCount += 1;
    }
    return met;
  }

  getSnapshot(): SlaSnapshot {
    const total = this.samples.length;
    if (total === 0) {
      return {
        thresholdMs: this.thresholdMs,
        totalEvaluations: 0,
        breachCount: 0,
        complianceRate: 1,
        p50Ms: 0,
        p95Ms: 0,
        maxMs: 0,
      };
    }
    const sorted = this.samples.toSorted((left, right) => left - right);
    const compliant = total - this.breachCount;
    return {
      thresholdMs: this.thresholdMs,
      totalEvaluations: total,
      breachCount: this.breachCount,
      complianceRate: Number((compliant / total).toFixed(4)),
      p50Ms: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      maxMs: sorted[sorted.length - 1] ?? 0,
    };
  }

  reset(): void {
    this.samples.length = 0;
    this.breachCount = 0;
  }
}

export interface GrowthBookFlagServiceOptions {
  readonly repository?: InMemoryFlagRepository;
  readonly clock?: () => number;
  readonly nowIso?: () => string;
  readonly onCloudEvent?: (event: CloudEventEnvelope) => void;
}

interface InternalEvaluationOutcome {
  readonly value: FlagValue;
  readonly variationKey: string;
  readonly reason: EvaluationReason;
  readonly bucket: number;
  readonly hashValue: number;
  readonly ruleId?: string;
  readonly experimentKey?: string;
  readonly degraded: boolean;
}

export class GrowthBookFlagService {
  private readonly repository: InMemoryFlagRepository;
  private readonly clock: () => number;
  private readonly nowIso: () => string;
  private readonly onCloudEvent?: (event: CloudEventEnvelope) => void;
  private readonly slaTracker = new SlaTracker(LOCAL_EVAL_SLA_MS);
  private readonly cloudEvents: CloudEventEnvelope[] = [];
  private eventSequence = 0;

  constructor(options: GrowthBookFlagServiceOptions = {}) {
    this.repository = options.repository ?? new InMemoryFlagRepository();
    this.clock = options.clock ?? (() => performance.now());
    this.nowIso = options.nowIso ?? (() => new Date().toISOString());
    this.onCloudEvent = options.onCloudEvent;
  }

  setStoreDegraded(degraded: boolean): void {
    this.repository.setDegraded(degraded);
  }

  isStoreDegraded(): boolean {
    return this.repository.isDegraded();
  }

  upsertFlag(context: TenantContext, input: UpsertFlagInput): FeatureFlagDefinition {
    assertTenantContext(context, WRITE_ROLES, "upsert_flag");
    if (input.tenantId !== undefined && input.tenantId !== context.tenantId) {
      throw new TenantIsolationError(
        `Tenant "${context.tenantId}" cannot modify flag owned by "${input.tenantId}".`
      );
    }
    if (input.flagKey.trim().length === 0) {
      throw new FlagValidationError("flagKey must be non-empty.");
    }
    const rolloutPercentage = input.rolloutPercentage ?? 100;
    assertPercentage(rolloutPercentage, "rolloutPercentage");
    validateVariations(input.variations);
    const rules = input.rules ?? [];
    for (const rule of rules) {
      assertPercentage(rule.rolloutPercentage, `rule "${rule.id}" rolloutPercentage`);
      validateVariations(rule.variations);
    }

    const existing = this.repository.getFlag(context.tenantId, input.flagKey);
    const now = this.nowIso();
    const definition: FeatureFlagDefinition = {
      flagKey: input.flagKey,
      tenantId: context.tenantId,
      description: input.description ?? existing?.description ?? "",
      enabled: input.enabled ?? existing?.enabled ?? true,
      killSwitch: input.killSwitch ?? existing?.killSwitch ?? false,
      killSwitchValue: input.killSwitchValue ?? existing?.killSwitchValue,
      defaultValue: input.defaultValue,
      onValue: input.onValue ?? true,
      rolloutPercentage,
      hashSeed: input.hashSeed ?? existing?.hashSeed ?? 0,
      hashSalt: input.hashSalt ?? existing?.hashSalt ?? input.flagKey,
      rules,
      overrides: existing?.overrides ?? {},
      experimentKey: input.experimentKey,
      variations: input.variations,
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const saved = this.repository.upsertFlag(definition);
    this.emitCloudEvent(context, input.flagKey, "flag.upserted", {
      version: saved.version,
      enabled: saved.enabled,
      rolloutPercentage: saved.rolloutPercentage,
    });
    return saved;
  }

  getFlag(context: TenantContext, flagKey: string): FeatureFlagDefinition | undefined {
    assertTenantContext(context, READ_ROLES, "get_flag");
    return this.repository.getFlag(context.tenantId, flagKey);
  }

  listFlags(context: TenantContext): FeatureFlagDefinition[] {
    assertTenantContext(context, READ_ROLES, "list_flags");
    return this.repository.listFlags(context.tenantId);
  }

  setKillSwitch(
    context: TenantContext,
    flagKey: string,
    active: boolean,
    killSwitchValue?: FlagValue
  ): FeatureFlagDefinition {
    assertTenantContext(context, ADMIN_ROLES, "set_kill_switch");
    const existing = this.repository.getFlag(context.tenantId, flagKey);
    if (existing === undefined) {
      throw new FlagNotFoundError(flagKey);
    }
    const updated: FeatureFlagDefinition = {
      ...existing,
      killSwitch: active,
      killSwitchValue: killSwitchValue !== undefined ? killSwitchValue : existing.killSwitchValue,
      version: existing.version + 1,
      updatedAt: this.nowIso(),
    };
    const saved = this.repository.upsertFlag(updated);
    this.emitCloudEvent(context, flagKey, "flag.kill_switch_updated", {
      killSwitch: saved.killSwitch,
      version: saved.version,
    });
    return saved;
  }

  setForcedOverride(
    context: TenantContext,
    flagKey: string,
    override: Omit<ForcedOverride, "updatedAt">
  ): FeatureFlagDefinition {
    assertTenantContext(context, WRITE_ROLES, "set_forced_override");
    if (override.subjectKey.trim().length === 0) {
      throw new FlagValidationError("override.subjectKey must be non-empty.");
    }
    const existing = this.repository.getFlag(context.tenantId, flagKey);
    if (existing === undefined) {
      throw new FlagNotFoundError(flagKey);
    }
    const updatedOverrides: Record<string, ForcedOverride> = {
      ...existing.overrides,
      [override.subjectKey]: {
        ...override,
        updatedAt: this.nowIso(),
      },
    };
    const updated: FeatureFlagDefinition = {
      ...existing,
      overrides: updatedOverrides,
      version: existing.version + 1,
      updatedAt: this.nowIso(),
    };
    const saved = this.repository.upsertFlag(updated);
    this.emitCloudEvent(context, flagKey, "flag.override_set", {
      subjectKey: override.subjectKey,
      variationKey: override.variationKey ?? "forced_override",
    });
    return saved;
  }

  removeForcedOverride(context: TenantContext, flagKey: string, subjectKey: string): FeatureFlagDefinition {
    assertTenantContext(context, WRITE_ROLES, "remove_forced_override");
    const existing = this.repository.getFlag(context.tenantId, flagKey);
    if (existing === undefined) {
      throw new FlagNotFoundError(flagKey);
    }
    const nextOverrides: Record<string, ForcedOverride> = {};
    for (const [key, value] of Object.entries(existing.overrides)) {
      if (key !== subjectKey) {
        nextOverrides[key] = value;
      }
    }
    const updated: FeatureFlagDefinition = {
      ...existing,
      overrides: nextOverrides,
      version: existing.version + 1,
      updatedAt: this.nowIso(),
    };
    const saved = this.repository.upsertFlag(updated);
    this.emitCloudEvent(context, flagKey, "flag.override_removed", {
      subjectKey,
    });
    return saved;
  }

  evaluateFlag(context: TenantContext, input: EvaluateFlagInput): FlagEvaluationResult {
    assertTenantContext(context, READ_ROLES, "evaluate_flag");
    if (input.flagKey.trim().length === 0) {
      throw new FlagValidationError("flagKey must be non-empty.");
    }
    if (input.subjectKey.trim().length === 0) {
      throw new FlagValidationError("subjectKey must be non-empty.");
    }

    const startedAt = this.clock();
    const fallbackValue = input.defaultValue ?? false;
    const outcome = this.resolveEvaluationOutcome(context, input, fallbackValue);
    const evaluationMs = Number(Math.max(0, this.clock() - startedAt).toFixed(4));
    const slaMet = this.slaTracker.record(evaluationMs);
    const evaluatedAt = this.nowIso();

    const result: FlagEvaluationResult = {
      flagKey: input.flagKey,
      tenantId: context.tenantId,
      subjectKey: input.subjectKey,
      value: outcome.value,
      variationKey: outcome.variationKey,
      reason: outcome.reason,
      bucket: outcome.bucket,
      hashValue: outcome.hashValue,
      ruleId: outcome.ruleId,
      experimentKey: outcome.experimentKey,
      degraded: outcome.degraded,
      evaluationMs,
      slaMet,
      evaluatedAt,
    };

    if (outcome.experimentKey !== undefined && input.recordAssignment !== false && !outcome.degraded) {
      this.recordExperimentAssignment(result, outcome.experimentKey);
    }

    this.emitCloudEvent(
      context,
      input.flagKey,
      outcome.degraded ? "flag.fallback_degraded" : "flag.evaluated",
      {
        subjectKey: input.subjectKey,
        reason: outcome.reason,
        variationKey: outcome.variationKey,
        bucket: outcome.bucket,
        degraded: outcome.degraded,
        evaluationMs,
        slaMet,
      }
    );

    return result;
  }

  listAssignments(context: TenantContext, filter?: AssignmentFilter): ExperimentAssignmentRecord[] {
    assertTenantContext(context, READ_ROLES, "list_assignments");
    return this.repository.listAssignments(context.tenantId, filter);
  }

  getSlaSnapshot(): SlaSnapshot {
    return this.slaTracker.getSnapshot();
  }

  getCloudEvents(tenantId?: string): CloudEventEnvelope[] {
    if (tenantId === undefined) {
      return [...this.cloudEvents];
    }
    return this.cloudEvents.filter((event) => event.data.tenantId === tenantId);
  }

  private resolveEvaluationOutcome(
    context: TenantContext,
    input: EvaluateFlagInput,
    fallbackValue: FlagValue
  ): InternalEvaluationOutcome {
    let flag: FeatureFlagDefinition | undefined;
    try {
      flag = this.repository.getFlag(context.tenantId, input.flagKey);
    } catch (error: unknown) {
      if (error instanceof FlagStoreDegradedError) {
        return {
          value: fallbackValue,
          variationKey: "degraded_default",
          reason: "store_degraded_fallback",
          bucket: -1,
          hashValue: 0,
          degraded: true,
        };
      }
      throw error;
    }

    if (flag === undefined) {
      return {
        value: fallbackValue,
        variationKey: "default",
        reason: "flag_not_found",
        bucket: -1,
        hashValue: 0,
        degraded: false,
      };
    }

    return this.evaluateLoadedFlag(flag, input);
  }

  private evaluateLoadedFlag(
    flag: FeatureFlagDefinition,
    input: EvaluateFlagInput
  ): InternalEvaluationOutcome {
    if (flag.killSwitch) {
      return {
        value: flag.killSwitchValue ?? flag.defaultValue,
        variationKey: "kill_switch",
        reason: "kill_switch",
        bucket: -1,
        hashValue: 0,
        degraded: false,
      };
    }

    const override = flag.overrides[input.subjectKey];
    if (override !== undefined) {
      return {
        value: override.value,
        variationKey: override.variationKey ?? "forced_override",
        reason: "forced_override",
        bucket: -1,
        hashValue: 0,
        degraded: false,
      };
    }

    if (!flag.enabled) {
      return {
        value: flag.defaultValue,
        variationKey: "disabled_default",
        reason: "flag_disabled",
        bucket: -1,
        hashValue: 0,
        degraded: false,
      };
    }

    const { hashValue, bucket } = computeStickyBucket(
      flag.tenantId,
      flag.flagKey,
      input.subjectKey,
      flag.hashSalt,
      flag.hashSeed
    );

    const ruleOutcome = this.evaluateRules(flag, input.attributes ?? {}, bucket, hashValue);
    if (ruleOutcome !== undefined) {
      return ruleOutcome;
    }

    return this.evaluateDefaultRollout(flag, bucket, hashValue);
  }

  private evaluateRules(
    flag: FeatureFlagDefinition,
    attributes: EvaluationAttributes,
    bucket: number,
    hashValue: number
  ): InternalEvaluationOutcome | undefined {
    for (const rule of flag.rules) {
      if (!matchesAllConditions(rule.conditions, attributes)) {
        continue;
      }
      if (bucket >= rule.rolloutPercentage) {
        continue;
      }
      return this.buildRuleOutcome(flag, rule, bucket, hashValue);
    }
    return undefined;
  }

  private buildRuleOutcome(
    flag: FeatureFlagDefinition,
    rule: TargetingRule,
    bucket: number,
    hashValue: number
  ): InternalEvaluationOutcome {
    if (rule.variations !== undefined && rule.variations.length > 0) {
      const selected = selectVariationByBucket(rule.variations, bucket, rule.rolloutPercentage);
      if (selected !== undefined) {
        return {
          value: selected.value,
          variationKey: selected.key,
          reason: "experiment_bucket",
          bucket,
          hashValue,
          ruleId: rule.id,
          experimentKey: rule.experimentKey ?? `${flag.flagKey}:${rule.id}`,
          degraded: false,
        };
      }
    }
    return {
      value: rule.value ?? flag.onValue,
      variationKey: `rule:${rule.id}`,
      reason: "targeting_rule",
      bucket,
      hashValue,
      ruleId: rule.id,
      degraded: false,
    };
  }

  private evaluateDefaultRollout(
    flag: FeatureFlagDefinition,
    bucket: number,
    hashValue: number
  ): InternalEvaluationOutcome {
    if (bucket < flag.rolloutPercentage) {
      if (flag.variations !== undefined && flag.variations.length > 0) {
        const selected = selectVariationByBucket(flag.variations, bucket, flag.rolloutPercentage);
        if (selected !== undefined) {
          return {
            value: selected.value,
            variationKey: selected.key,
            reason: "experiment_bucket",
            bucket,
            hashValue,
            experimentKey: flag.experimentKey ?? flag.flagKey,
            degraded: false,
          };
        }
      }
      return {
        value: flag.onValue,
        variationKey: "rollout_on",
        reason: "percentage_rollout",
        bucket,
        hashValue,
        degraded: false,
      };
    }

    return {
      value: flag.defaultValue,
      variationKey: "default",
      reason: "percentage_rollout",
      bucket,
      hashValue,
      degraded: false,
    };
  }

  private recordExperimentAssignment(result: FlagEvaluationResult, experimentKey: string): void {
    const assignmentHash = murmurHash3_32(
      `${result.tenantId}:${result.flagKey}:${experimentKey}:${result.subjectKey}`,
      17
    );
    const record: ExperimentAssignmentRecord = {
      id: `asgn_${assignmentHash.toString(16).padStart(8, "0")}`,
      tableName: EXPERIMENT_ASSIGNMENTS_TABLE,
      tenantId: result.tenantId,
      flagKey: result.flagKey,
      experimentKey,
      subjectKey: result.subjectKey,
      variationKey: result.variationKey,
      assignedValue: result.value,
      bucket: result.bucket,
      hashValue: result.hashValue,
      ruleId: result.ruleId,
      assignedAt: result.evaluatedAt,
    };
    this.repository.recordAssignment(record);
  }

  private emitCloudEvent(
    context: TenantContext,
    flagKey: string,
    action: string,
    details: Record<string, unknown>
  ): void {
    this.eventSequence += 1;
    const digest = murmurHash3_32(
      `${context.tenantId}:${flagKey}:${action}:${String(this.eventSequence)}`,
      31
    );
    const envelope: CloudEventEnvelope = {
      specversion: "1.0",
      id: `ce_${String(this.eventSequence)}_${digest.toString(16).padStart(8, "0")}`,
      source: CLOUDEVENT_SOURCE,
      type: CLOUDEVENT_TYPE,
      subject: `${context.tenantId}/${flagKey}`,
      time: this.nowIso(),
      datacontenttype: "application/json",
      data: {
        action,
        tenantId: context.tenantId,
        actorId: context.actorId,
        flagKey,
        ownership: MODULE_OWNERSHIP,
        contract: TELEMETRY_CONTRACT,
        adapterTier: ADAPTER_TIER,
        owner: MODULE_OWNER,
        details,
      },
    };
    this.cloudEvents.push(envelope);
    if (this.onCloudEvent !== undefined) {
      this.onCloudEvent(envelope);
    }
  }
}
