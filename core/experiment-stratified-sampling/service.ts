import {
  type ArmQuotaStatus,
  type AssignmentSource,
  type CorrelateExposureInput,
  type CreateStratifiedExperimentInput,
  CrossTenantAccessError,
  ExperimentNotFoundError,
  type ExperimentSamplingTelemetry,
  type ExposureCorrelationRecord,
  type FallbackMode,
  type R16Assignment,
  type R16AssignmentProvider,
  type SampleDecisionReason,
  type SampleEvaluationInput,
  type SampleEvaluationResult,
  type StratifiedExperimentConfig,
  ValidationError,
} from "./types";

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;
const UINT32_RANGE = 0x100000000;
const DEFAULT_ARMS: readonly string[] = ["control", "treatment"];
const DEFAULT_MAX_SKEW_PCT = 2;
const DEFAULT_SAMPLING_RATE = 1;

export function fnv1aHash32(input: string): number {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME);
  }
  return hash >>> 0;
}

export function fnv1aHashHex(input: string): string {
  return fnv1aHash32(input).toString(16).padStart(8, "0");
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeSkewPct(counts: readonly number[]): number {
  if (counts.length === 0) {
    return 0;
  }
  let total = 0;
  let minCount = Number.POSITIVE_INFINITY;
  let maxCount = 0;
  for (const count of counts) {
    total += count;
    if (count < minCount) {
      minCount = count;
    }
    if (count > maxCount) {
      maxCount = count;
    }
  }
  if (total === 0) {
    return 0;
  }
  return roundTwoDecimals(((maxCount - minCount) / total) * 100);
}

interface ResolvedAssignment {
  readonly arm: string;
  readonly variantHash: string;
  readonly assignmentSource: AssignmentSource;
  readonly fallbackMode: FallbackMode;
  readonly exposureEventId: string | null;
}

interface SubjectSampleRecord {
  readonly arm: string;
  readonly variantHash: string;
  readonly assignmentSource: AssignmentSource;
  readonly fallbackMode: FallbackMode;
  readonly r07ExposureEventId: string | null;
  readonly sampledAt: string;
}

interface ExperimentState {
  readonly config: StratifiedExperimentConfig;
  readonly armCounts: Map<string, number>;
  readonly sampledSubjects: Map<string, SubjectSampleRecord>;
  readonly correlations: ExposureCorrelationRecord[];
  totalEvaluated: number;
  fallbackEvaluations: number;
}

export class InMemoryR16AssignmentProvider implements R16AssignmentProvider {
  private available: boolean;
  private readonly assignments = new Map<string, R16Assignment>();

  public constructor(available = true) {
    this.available = available;
  }

  public isAvailable(): boolean {
    return this.available;
  }

  public setAvailable(available: boolean): void {
    this.available = available;
  }

  public registerAssignment(tenantId: string, assignment: R16Assignment): void {
    const key = this.buildKey(tenantId, assignment.experimentId, assignment.subjectId);
    this.assignments.set(key, assignment);
  }

  public getAssignment(tenantId: string, experimentId: string, subjectId: string): R16Assignment | null {
    if (!this.available) {
      return null;
    }
    const key = this.buildKey(tenantId, experimentId, subjectId);
    const found = this.assignments.get(key);
    return found ?? null;
  }

  private buildKey(tenantId: string, experimentId: string, subjectId: string): string {
    return `${tenantId}::${experimentId}::${subjectId}`;
  }
}

export class ExperimentStratifiedSamplingService {
  private readonly experiments = new Map<string, ExperimentState>();
  private readonly provider: R16AssignmentProvider | null;

  public constructor(provider?: R16AssignmentProvider) {
    this.provider = provider ?? null;
  }

  public createExperiment(input: CreateStratifiedExperimentInput): StratifiedExperimentConfig {
    const tenantId = this.requireNonEmpty(input.tenantId, "tenantId");
    const experimentId = this.requireNonEmpty(input.experimentId, "experimentId");
    const name = this.requireNonEmpty(input.name, "name");
    const arms = this.validateArms(input.arms ?? DEFAULT_ARMS);
    const perArmQuota = this.validateQuota(input.perArmQuota);
    const maxSkewPct = this.validateMaxSkewPct(input.maxSkewPct ?? DEFAULT_MAX_SKEW_PCT);
    const samplingRate = this.validateSamplingRate(input.samplingRate ?? DEFAULT_SAMPLING_RATE);

    const existing = this.experiments.get(experimentId);
    if (existing !== undefined && existing.config.tenantId !== tenantId) {
      throw new CrossTenantAccessError(experimentId);
    }

    const now = new Date().toISOString();
    const config: StratifiedExperimentConfig = {
      tenantId,
      experimentId,
      name,
      arms,
      perArmQuota,
      maxSkewPct,
      samplingRate,
      createdAt: existing === undefined ? now : existing.config.createdAt,
      updatedAt: now,
    };

    const armCounts = new Map<string, number>();
    for (const arm of arms) {
      armCounts.set(arm, 0);
    }

    this.experiments.set(experimentId, {
      config,
      armCounts,
      sampledSubjects: new Map<string, SubjectSampleRecord>(),
      correlations: [],
      totalEvaluated: 0,
      fallbackEvaluations: 0,
    });

    return config;
  }

  public evaluateSample(input: SampleEvaluationInput): SampleEvaluationResult {
    const tenantId = this.requireNonEmpty(input.tenantId, "tenantId");
    const experimentId = this.requireNonEmpty(input.experimentId, "experimentId");
    const subjectId = this.requireNonEmpty(input.subjectId, "subjectId");
    const state = this.getOwnedState(tenantId, experimentId);
    const now = new Date().toISOString();

    const prior = state.sampledSubjects.get(subjectId);
    if (prior !== undefined) {
      return this.buildAlreadySampledResult(state, subjectId, prior, now);
    }

    state.totalEvaluated += 1;
    const resolved = this.resolveAssignment(state.config, input);
    if (resolved.fallbackMode === "uniform_random") {
      state.fallbackEvaluations += 1;
    }

    const reason = this.decideSampling(state, subjectId, resolved.arm);
    const sampled = reason === "sampled";
    if (sampled) {
      this.commitSample(state, subjectId, resolved, now);
    }

    if (resolved.exposureEventId !== null) {
      this.appendCorrelation(state, {
        subjectId,
        arm: resolved.arm,
        r07ExposureEventId: resolved.exposureEventId,
        r16VariantHash: resolved.variantHash,
        sampled,
        fallbackMode: resolved.fallbackMode,
        recordedAt: now,
      });
    }

    const skewPct = this.getCurrentSkewPct(state);
    return {
      tenantId,
      experimentId,
      subjectId,
      arm: resolved.arm,
      sampled,
      reason,
      assignmentSource: resolved.assignmentSource,
      fallbackMode: resolved.fallbackMode,
      variantHash: resolved.variantHash,
      r07ExposureEventId: resolved.exposureEventId,
      armQuotaStatus: this.buildArmQuotaStatus(state, resolved.arm),
      skewPct,
      withinSkewBudget: skewPct < state.config.maxSkewPct,
      evaluatedAt: now,
    };
  }

  public correlateExposureEvent(input: CorrelateExposureInput): ExposureCorrelationRecord {
    const tenantId = this.requireNonEmpty(input.tenantId, "tenantId");
    const experimentId = this.requireNonEmpty(input.experimentId, "experimentId");
    const subjectId = this.requireNonEmpty(input.subjectId, "subjectId");
    const r07ExposureEventId = this.requireNonEmpty(input.r07ExposureEventId, "r07ExposureEventId");
    const state = this.getOwnedState(tenantId, experimentId);
    const existingSample = state.sampledSubjects.get(subjectId);
    const fallbackArm = this.selectUniformArm(state.config.arms, experimentId, subjectId);
    const requestedArm = this.resolveCorrelationArm(
      state.config.arms,
      input.arm,
      existingSample?.arm ?? fallbackArm
    );
    const variantHash =
      input.r16VariantHash?.trim() ||
      existingSample?.variantHash ||
      fnv1aHashHex(`${experimentId}:${subjectId}`);
    const fallbackMode: FallbackMode =
      existingSample === undefined ? "uniform_random" : existingSample.fallbackMode;

    return this.appendCorrelation(state, {
      subjectId,
      arm: requestedArm,
      r07ExposureEventId,
      r16VariantHash: variantHash,
      sampled: existingSample !== undefined,
      fallbackMode,
      recordedAt: new Date().toISOString(),
    });
  }

  public getTelemetry(tenantId: string, experimentId: string): ExperimentSamplingTelemetry {
    const validTenant = this.requireNonEmpty(tenantId, "tenantId");
    const validExperiment = this.requireNonEmpty(experimentId, "experimentId");
    const state = this.getOwnedState(validTenant, validExperiment);
    return this.buildTelemetry(state);
  }

  public listExperiments(tenantId: string): readonly ExperimentSamplingTelemetry[] {
    const validTenant = this.requireNonEmpty(tenantId, "tenantId");
    const owned: ExperimentState[] = [];
    for (const state of this.experiments.values()) {
      if (state.config.tenantId === validTenant) {
        owned.push(state);
      }
    }
    return owned
      .toSorted((left, right) => left.config.experimentId.localeCompare(right.config.experimentId))
      .map((state) => this.buildTelemetry(state));
  }

  private resolveAssignment(
    config: StratifiedExperimentConfig,
    input: SampleEvaluationInput
  ): ResolvedAssignment {
    const explicitExposure = input.r07ExposureEventId?.trim() || null;
    if (input.r16ServiceOffline) {
      return this.buildUniformFallback(config, input.subjectId, explicitExposure);
    }

    const directAssignment = this.tryDirectR16Assignment(config, input, explicitExposure);
    if (directAssignment !== null) {
      return directAssignment;
    }

    const providerAssignment = this.tryProviderR16Assignment(config, input.subjectId, explicitExposure);
    if (providerAssignment !== null) {
      return providerAssignment;
    }

    return this.buildUniformFallback(config, input.subjectId, explicitExposure);
  }

  private tryDirectR16Assignment(
    config: StratifiedExperimentConfig,
    input: SampleEvaluationInput,
    explicitExposure: string | null
  ): ResolvedAssignment | null {
    const variantHash = input.r16VariantHash?.trim() ?? "";
    const explicitArm = input.r16Arm?.trim() ?? "";
    if (explicitArm.length > 0 && variantHash.length > 0) {
      if (!config.arms.includes(explicitArm)) {
        throw new ValidationError(
          `Arm "${explicitArm}" is not configured for experiment "${config.experimentId}"`
        );
      }
      return {
        arm: explicitArm,
        variantHash,
        assignmentSource: "r16_service",
        fallbackMode: "none",
        exposureEventId: explicitExposure,
      };
    }

    if (variantHash.length > 0) {
      const armIndex = fnv1aHash32(variantHash) % config.arms.length;
      const mappedArm = config.arms[armIndex];
      if (mappedArm !== undefined) {
        return {
          arm: mappedArm,
          variantHash,
          assignmentSource: "r16_service",
          fallbackMode: "none",
          exposureEventId: explicitExposure,
        };
      }
    }

    return null;
  }

  private tryProviderR16Assignment(
    config: StratifiedExperimentConfig,
    subjectId: string,
    explicitExposure: string | null
  ): ResolvedAssignment | null {
    if (this.provider === null || !this.provider.isAvailable()) {
      return null;
    }
    const found = this.provider.getAssignment(config.tenantId, config.experimentId, subjectId);
    if (found === null || !config.arms.includes(found.arm)) {
      return null;
    }
    return {
      arm: found.arm,
      variantHash: found.variantHash,
      assignmentSource: "r16_service",
      fallbackMode: "none",
      exposureEventId: explicitExposure ?? found.exposureEventId ?? null,
    };
  }

  private buildUniformFallback(
    config: StratifiedExperimentConfig,
    subjectId: string,
    explicitExposure: string | null
  ): ResolvedAssignment {
    const seed = `${config.experimentId}:${subjectId}`;
    const arm = this.selectUniformArm(config.arms, config.experimentId, subjectId);
    return {
      arm,
      variantHash: fnv1aHashHex(seed),
      assignmentSource: "uniform_random_fallback",
      fallbackMode: "uniform_random",
      exposureEventId: explicitExposure,
    };
  }

  private selectUniformArm(arms: readonly string[], experimentId: string, subjectId: string): string {
    const hash = fnv1aHash32(`${experimentId}:${subjectId}`);
    const index = hash % arms.length;
    const arm = arms[index];
    if (arm === undefined) {
      throw new ValidationError("Experiment has no configured arms");
    }
    return arm;
  }

  private decideSampling(state: ExperimentState, subjectId: string, arm: string): SampleDecisionReason {
    const currentCount = state.armCounts.get(arm) ?? 0;
    if (currentCount >= state.config.perArmQuota) {
      return "arm_quota_reached";
    }

    if (state.config.samplingRate < 1) {
      const gateHash = fnv1aHash32(`${state.config.experimentId}:${subjectId}:sample_gate`);
      if (gateHash / UINT32_RANGE >= state.config.samplingRate) {
        return "below_sampling_rate";
      }
    }

    const projectedCounts = this.getProjectedCounts(state, arm);
    const projectedMin = Math.min(...projectedCounts);
    const projectedMax = Math.max(...projectedCounts);
    const projectedSkew = computeSkewPct(projectedCounts);
    const leadAllowed = projectedMax - projectedMin <= 1;
    const skewAllowed = projectedSkew < state.config.maxSkewPct;

    if (!leadAllowed && !skewAllowed) {
      return "skew_guard_held";
    }

    return "sampled";
  }

  private getProjectedCounts(state: ExperimentState, targetArm: string): number[] {
    const counts: number[] = [];
    for (const arm of state.config.arms) {
      const current = state.armCounts.get(arm) ?? 0;
      counts.push(arm === targetArm ? current + 1 : current);
    }
    return counts;
  }

  private commitSample(
    state: ExperimentState,
    subjectId: string,
    resolved: ResolvedAssignment,
    now: string
  ): void {
    const current = state.armCounts.get(resolved.arm) ?? 0;
    state.armCounts.set(resolved.arm, current + 1);
    state.sampledSubjects.set(subjectId, {
      arm: resolved.arm,
      variantHash: resolved.variantHash,
      assignmentSource: resolved.assignmentSource,
      fallbackMode: resolved.fallbackMode,
      r07ExposureEventId: resolved.exposureEventId,
      sampledAt: now,
    });
  }

  private buildAlreadySampledResult(
    state: ExperimentState,
    subjectId: string,
    prior: SubjectSampleRecord,
    now: string
  ): SampleEvaluationResult {
    const skewPct = this.getCurrentSkewPct(state);
    return {
      tenantId: state.config.tenantId,
      experimentId: state.config.experimentId,
      subjectId,
      arm: prior.arm,
      sampled: true,
      reason: "already_sampled",
      assignmentSource: prior.assignmentSource,
      fallbackMode: prior.fallbackMode,
      variantHash: prior.variantHash,
      r07ExposureEventId: prior.r07ExposureEventId,
      armQuotaStatus: this.buildArmQuotaStatus(state, prior.arm),
      skewPct,
      withinSkewBudget: skewPct < state.config.maxSkewPct,
      evaluatedAt: now,
    };
  }

  private appendCorrelation(
    state: ExperimentState,
    entry: Omit<ExposureCorrelationRecord, "correlationId" | "tenantId" | "experimentId">
  ): ExposureCorrelationRecord {
    const correlationId = `corr_${fnv1aHashHex(
      `${state.config.experimentId}:${entry.subjectId}:${entry.r07ExposureEventId}:${state.correlations.length}`
    )}`;
    const record: ExposureCorrelationRecord = {
      correlationId,
      tenantId: state.config.tenantId,
      experimentId: state.config.experimentId,
      subjectId: entry.subjectId,
      arm: entry.arm,
      r07ExposureEventId: entry.r07ExposureEventId,
      r16VariantHash: entry.r16VariantHash,
      sampled: entry.sampled,
      fallbackMode: entry.fallbackMode,
      recordedAt: entry.recordedAt,
    };
    state.correlations.push(record);
    return record;
  }

  private buildTelemetry(state: ExperimentState): ExperimentSamplingTelemetry {
    const armStatuses = state.config.arms.map((arm) => this.buildArmQuotaStatus(state, arm));
    const totalSampled = armStatuses.reduce((sum, item) => sum + item.sampledCount, 0);
    const skewPct = this.getCurrentSkewPct(state);

    return {
      tenantId: state.config.tenantId,
      experimentId: state.config.experimentId,
      name: state.config.name,
      perArmQuota: state.config.perArmQuota,
      maxSkewPct: state.config.maxSkewPct,
      totalSampled,
      totalEvaluated: state.totalEvaluated,
      fallbackEvaluations: state.fallbackEvaluations,
      skewPct,
      withinSkewBudget: skewPct < state.config.maxSkewPct,
      arms: armStatuses,
      correlatedExposureCount: state.correlations.length,
      correlations: [...state.correlations],
    };
  }

  private buildArmQuotaStatus(state: ExperimentState, arm: string): ArmQuotaStatus {
    const sampledCount = state.armCounts.get(arm) ?? 0;
    const quota = state.config.perArmQuota;
    const remaining = Math.max(0, quota - sampledCount);
    const fillRatePct = roundTwoDecimals((sampledCount / quota) * 100);
    return {
      arm,
      sampledCount,
      quota,
      fillRatePct,
      remaining,
      quotaReached: sampledCount >= quota,
    };
  }

  private getCurrentSkewPct(state: ExperimentState): number {
    const counts = state.config.arms.map((arm) => state.armCounts.get(arm) ?? 0);
    return computeSkewPct(counts);
  }

  private getOwnedState(tenantId: string, experimentId: string): ExperimentState {
    const state = this.experiments.get(experimentId);
    if (state === undefined) {
      throw new ExperimentNotFoundError(experimentId);
    }
    if (state.config.tenantId !== tenantId) {
      throw new CrossTenantAccessError(experimentId);
    }
    return state;
  }

  private resolveCorrelationArm(
    arms: readonly string[],
    requestedArm: string | undefined,
    fallbackArm: string
  ): string {
    if (requestedArm === undefined || requestedArm.trim().length === 0) {
      return fallbackArm;
    }
    const trimmed = requestedArm.trim();
    if (!arms.includes(trimmed)) {
      throw new ValidationError(`Unknown experiment arm "${trimmed}"`);
    }
    return trimmed;
  }

  private requireNonEmpty(value: string, fieldName: string): string {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new ValidationError(`${fieldName} is required`);
    }
    return trimmed;
  }

  private validateArms(arms: readonly string[]): readonly string[] {
    const normalized: string[] = [];
    for (const rawArm of arms) {
      const arm = rawArm.trim();
      if (arm.length === 0) {
        throw new ValidationError("Arm names must be non-empty strings");
      }
      if (!normalized.includes(arm)) {
        normalized.push(arm);
      }
    }
    if (normalized.length < 2) {
      throw new ValidationError("At least 2 distinct experiment arms are required");
    }
    return normalized;
  }

  private validateQuota(quota: number): number {
    if (!Number.isInteger(quota) || quota < 1) {
      throw new ValidationError("perArmQuota must be a positive integer");
    }
    return quota;
  }

  private validateMaxSkewPct(maxSkewPct: number): number {
    if (!Number.isFinite(maxSkewPct) || maxSkewPct <= 0 || maxSkewPct > 100) {
      throw new ValidationError("maxSkewPct must be between 0 and 100");
    }
    return maxSkewPct;
  }

  private validateSamplingRate(samplingRate: number): number {
    if (!Number.isFinite(samplingRate) || samplingRate <= 0 || samplingRate > 1) {
      throw new ValidationError("samplingRate must be in (0, 1]");
    }
    return samplingRate;
  }
}
