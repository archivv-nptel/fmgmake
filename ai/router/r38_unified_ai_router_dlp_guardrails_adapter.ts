/**
 * R22-F10: R38 Unified AI Router & DLP Guardrails — Thin Adapter, DLP Scanner & Pareto Router
 * Part of #7 (R22-F10)
 *
 * Ownership: THIN-ADAPTER | Owner: R38 | Reuse: R22-E004 | Contract: contracts.ai.router.openai.v1
 */
import {
  DEFAULT_CANDIDATE_MODELS,
  DlpViolationError,
  NoEligibleModelError,
  R22_F10_SES2_FALLBACK_BUDGET_MS,
  RebacPermissionDeniedError,
  type TCandidateModel,
  type TChatMessage,
  type TDlpEntityKind,
  type TDlpMode,
  type TDlpReport,
  type TRouterRequest,
  type TRoutingProfile,
  type TRoutingTraceEntity,
  type TTenantConstraints,
} from "./r38_unified_ai_router_dlp_guardrails_schema";

// ============================================================================
// 1. DLP Guardrails Engine (EMAIL, SSN, CREDIT_CARD, API_KEY, IPV4)
// ============================================================================

const API_KEY_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|api[_-]?key\s*[:=]\s*['"]?[A-Za-z0-9._-]{16,}['"]?)\b/gi;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const CREDIT_CARD_CANDIDATE_PATTERN = /\b(?:\d[ -]*?){13,19}\b/g;
const IPV4_PATTERN = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;

export const createEmptyFindingsByKind = (): Record<TDlpEntityKind, number> => ({
  EMAIL: 0,
  SSN: 0,
  CREDIT_CARD: 0,
  API_KEY: 0,
  IPV4: 0,
});

export const isValidLuhn = (rawDigits: string): boolean => {
  const digits = rawDigits.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
};

const replaceWithCounter = (
  input: string,
  pattern: RegExp,
  kind: TDlpEntityKind,
  counts: Record<TDlpEntityKind, number>,
  validator?: (match: string) => boolean
): string => {
  const token = `[REDACTED_${kind}]`;
  return input.replace(pattern, (match) => {
    if (validator && !validator(match)) {
      return match;
    }
    counts[kind] += 1;
    return token;
  });
};

export interface TDlpTextScanResult {
  sanitizedText: string;
  findingsByKind: Record<TDlpEntityKind, number>;
  totalFindings: number;
}

export const scanAndSanitizeText = (text: string): TDlpTextScanResult => {
  const findingsByKind = createEmptyFindingsByKind();
  let current = text;

  current = replaceWithCounter(current, API_KEY_PATTERN, "API_KEY", findingsByKind);
  current = replaceWithCounter(current, EMAIL_PATTERN, "EMAIL", findingsByKind);
  current = replaceWithCounter(current, SSN_PATTERN, "SSN", findingsByKind);
  current = replaceWithCounter(
    current,
    CREDIT_CARD_CANDIDATE_PATTERN,
    "CREDIT_CARD",
    findingsByKind,
    isValidLuhn
  );
  current = replaceWithCounter(current, IPV4_PATTERN, "IPV4", findingsByKind);

  const totalFindings =
    findingsByKind.API_KEY +
    findingsByKind.EMAIL +
    findingsByKind.SSN +
    findingsByKind.CREDIT_CARD +
    findingsByKind.IPV4;

  return { sanitizedText: current, findingsByKind, totalFindings };
};

const mergeFindings = (
  target: Record<TDlpEntityKind, number>,
  source: Record<TDlpEntityKind, number>
): void => {
  target.API_KEY += source.API_KEY;
  target.EMAIL += source.EMAIL;
  target.SSN += source.SSN;
  target.CREDIT_CARD += source.CREDIT_CARD;
  target.IPV4 += source.IPV4;
};

export interface TDlpGuardrailResult {
  sanitizedPrompt?: string;
  sanitizedContext?: string;
  sanitizedMessages?: TChatMessage[];
  report: TDlpReport;
}

export const applyDlpGuardrails = (request: TRouterRequest): TDlpGuardrailResult => {
  const findingsByKind = createEmptyFindingsByKind();
  let totalFindings = 0;

  let sanitizedPrompt: string | undefined;
  if (request.prompt !== undefined) {
    const res = scanAndSanitizeText(request.prompt);
    sanitizedPrompt = res.sanitizedText;
    mergeFindings(findingsByKind, res.findingsByKind);
    totalFindings += res.totalFindings;
  }

  let sanitizedContext: string | undefined;
  if (request.context !== undefined) {
    const res = scanAndSanitizeText(request.context);
    sanitizedContext = res.sanitizedText;
    mergeFindings(findingsByKind, res.findingsByKind);
    totalFindings += res.totalFindings;
  }

  let sanitizedMessages: TChatMessage[] | undefined;
  if (request.messages !== undefined) {
    sanitizedMessages = request.messages.map((msg) => {
      const res = scanAndSanitizeText(msg.content);
      mergeFindings(findingsByKind, res.findingsByKind);
      totalFindings += res.totalFindings;
      return { role: msg.role, content: res.sanitizedText };
    });
  }

  const mode: TDlpMode = request.dlpMode;
  const report: TDlpReport = {
    mode,
    hasViolations: totalFindings > 0,
    totalFindings,
    redactedCount: mode === "redact" ? totalFindings : 0,
    findingsByKind,
  };

  if (mode === "block" && totalFindings > 0) {
    throw new DlpViolationError(report);
  }

  return { sanitizedPrompt, sanitizedContext, sanitizedMessages, report };
};

// ============================================================================
// 2. Pareto Cost-Latency-Quality Router (contracts.ai.router.openai.v1)
// ============================================================================

export const dominatesCandidate = (a: TCandidateModel, b: TCandidateModel): boolean => {
  const noWorse =
    a.costPer1kTokensUsd <= b.costPer1kTokensUsd &&
    a.estimatedLatencyMs <= b.estimatedLatencyMs &&
    a.qualityScore >= b.qualityScore;
  if (!noWorse) {
    return false;
  }
  return (
    a.costPer1kTokensUsd < b.costPer1kTokensUsd ||
    a.estimatedLatencyMs < b.estimatedLatencyMs ||
    a.qualityScore > b.qualityScore
  );
};

const matchesConstraints = (candidate: TCandidateModel, constraints?: TTenantConstraints): boolean => {
  if (!constraints) {
    return true;
  }
  if (
    constraints.maxCostPer1kTokensUsd !== undefined &&
    candidate.costPer1kTokensUsd > constraints.maxCostPer1kTokensUsd
  ) {
    return false;
  }
  if (constraints.maxLatencyMs !== undefined && candidate.estimatedLatencyMs > constraints.maxLatencyMs) {
    return false;
  }
  if (constraints.minQualityScore !== undefined && candidate.qualityScore < constraints.minQualityScore) {
    return false;
  }
  if (
    constraints.allowedProviders !== undefined &&
    constraints.allowedProviders.length > 0 &&
    !constraints.allowedProviders.includes(candidate.provider)
  ) {
    return false;
  }
  return true;
};

export const filterEligibleCandidates = (
  candidates: readonly TCandidateModel[],
  constraints?: TTenantConstraints
): TCandidateModel[] => candidates.filter((candidate) => matchesConstraints(candidate, constraints));

export const computeParetoFrontier = (candidates: readonly TCandidateModel[]): TCandidateModel[] => {
  const frontier = candidates.filter(
    (candidate, idx) =>
      !candidates.some((other, otherIdx) => otherIdx !== idx && dominatesCandidate(other, candidate))
  );
  return frontier.toSorted((a, b) => a.modelId.localeCompare(b.modelId));
};

const computeNormalizedLowerBetter = (value: number, minVal: number, maxVal: number): number =>
  maxVal === minVal ? 1 : (maxVal - value) / (maxVal - minVal);

const computeNormalizedHigherBetter = (value: number, minVal: number, maxVal: number): number =>
  maxVal === minVal ? 1 : (value - minVal) / (maxVal - minVal);

const computeBalancedScores = (frontier: readonly TCandidateModel[]): Map<string, number> => {
  const costs = frontier.map((c) => c.costPer1kTokensUsd);
  const latencies = frontier.map((c) => c.estimatedLatencyMs);
  const qualities = frontier.map((c) => c.qualityScore);

  const minCost = Math.min(...costs);
  const maxCost = Math.max(...costs);
  const minLatency = Math.min(...latencies);
  const maxLatency = Math.max(...latencies);
  const minQuality = Math.min(...qualities);
  const maxQuality = Math.max(...qualities);

  const scores = new Map<string, number>();
  for (const c of frontier) {
    const costScore = computeNormalizedLowerBetter(c.costPer1kTokensUsd, minCost, maxCost);
    const latencyScore = computeNormalizedLowerBetter(c.estimatedLatencyMs, minLatency, maxLatency);
    const qualityScore = computeNormalizedHigherBetter(c.qualityScore, minQuality, maxQuality);
    scores.set(c.modelId, (costScore + latencyScore + qualityScore) / 3);
  }
  return scores;
};

const compareByProfile = (
  a: TCandidateModel,
  b: TCandidateModel,
  profile: TRoutingProfile,
  balancedScores: ReadonlyMap<string, number>
): number => {
  if (profile === "lowest_cost") {
    return (
      a.costPer1kTokensUsd - b.costPer1kTokensUsd ||
      a.estimatedLatencyMs - b.estimatedLatencyMs ||
      b.qualityScore - a.qualityScore ||
      a.modelId.localeCompare(b.modelId)
    );
  }
  if (profile === "lowest_latency") {
    return (
      a.estimatedLatencyMs - b.estimatedLatencyMs ||
      a.costPer1kTokensUsd - b.costPer1kTokensUsd ||
      b.qualityScore - a.qualityScore ||
      a.modelId.localeCompare(b.modelId)
    );
  }
  if (profile === "highest_quality") {
    return (
      b.qualityScore - a.qualityScore ||
      a.costPer1kTokensUsd - b.costPer1kTokensUsd ||
      a.estimatedLatencyMs - b.estimatedLatencyMs ||
      a.modelId.localeCompare(b.modelId)
    );
  }
  const scoreA = balancedScores.get(a.modelId) ?? 0;
  const scoreB = balancedScores.get(b.modelId) ?? 0;
  return (
    scoreB - scoreA ||
    b.qualityScore - a.qualityScore ||
    a.costPer1kTokensUsd - b.costPer1kTokensUsd ||
    a.estimatedLatencyMs - b.estimatedLatencyMs ||
    a.modelId.localeCompare(b.modelId)
  );
};

export interface TParetoDecision {
  selected: TCandidateModel;
  paretoFrontier: TCandidateModel[];
  eligibleCount: number;
  dominatedCount: number;
}

export const routeWithPareto = (
  candidates: readonly TCandidateModel[] = DEFAULT_CANDIDATE_MODELS,
  profile: TRoutingProfile = "balanced",
  constraints?: TTenantConstraints
): TParetoDecision => {
  const eligible = filterEligibleCandidates(candidates, constraints);
  if (eligible.length === 0) {
    throw new NoEligibleModelError(
      "No candidate models satisfy the active tenant cost, latency, quality, or provider constraints"
    );
  }
  const paretoFrontier = computeParetoFrontier(eligible);
  const balancedScores = computeBalancedScores(paretoFrontier);
  const ranked = paretoFrontier.toSorted((a, b) => compareByProfile(a, b, profile, balancedScores));
  const selected = ranked[0];
  return {
    selected,
    paretoFrontier,
    eligibleCount: eligible.length,
    dominatedCount: eligible.length - paretoFrontier.length,
  };
};

// ============================================================================
// 3. OWN-04 Thin Adapter, ReBAC Check, SES-2 Fallback & Trace Repository
// ============================================================================

export interface TRebacCheckInput {
  tenantId: string;
  subjectId: string;
  permission: string;
  resource: string;
}

export interface IRebacAuthorizer {
  checkPermission(input: TRebacCheckInput): Promise<"allow" | "deny">;
}

export interface TUpstreamRouteInput {
  tenantId: string;
  routingProfile: TRoutingProfile;
  candidates: readonly TCandidateModel[];
  constraints?: TTenantConstraints;
}

export interface TUpstreamRouteOutput {
  selectedModelId: string;
  upstreamLatencyMs?: number;
}

export interface IUpstreamR38Router {
  route(input: TUpstreamRouteInput): Promise<TUpstreamRouteOutput>;
}

export interface TStoredIdempotencyRecord {
  payloadHash: string;
  trace: TRoutingTraceEntity;
  responseJson: string;
}

export interface IRoutingTraceRepository {
  saveTrace(record: TStoredIdempotencyRecord): void;
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): TStoredIdempotencyRecord | undefined;
  listByTenant(tenantId: string, limit?: number): TRoutingTraceEntity[];
  clear(): void;
}

export class InMemoryRoutingTraceRepository implements IRoutingTraceRepository {
  private readonly tracesByTenant = new Map<string, TRoutingTraceEntity[]>();
  private readonly idempotencyIndex = new Map<string, TStoredIdempotencyRecord>();

  private makeKey(tenantId: string, idempotencyKey: string): string {
    return `${tenantId}::${idempotencyKey}`;
  }

  public saveTrace(record: TStoredIdempotencyRecord): void {
    const key = this.makeKey(record.trace.tenant_id, record.trace.idempotency_key);
    this.idempotencyIndex.set(key, record);
    const existing = this.tracesByTenant.get(record.trace.tenant_id) ?? [];
    existing.push(record.trace);
    this.tracesByTenant.set(record.trace.tenant_id, existing);
  }

  public findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): TStoredIdempotencyRecord | undefined {
    return this.idempotencyIndex.get(this.makeKey(tenantId, idempotencyKey));
  }

  public listByTenant(tenantId: string, limit = 50): TRoutingTraceEntity[] {
    const traces = this.tracesByTenant.get(tenantId) ?? [];
    const safeLimit = Math.max(1, Math.min(limit, 200));
    return traces.toSorted((a, b) => b.created_at_ms - a.created_at_ms).slice(0, safeLimit);
  }

  public clear(): void {
    this.tracesByTenant.clear();
    this.idempotencyIndex.clear();
  }
}

export interface TR38AdapterOptions {
  upstreamRouter?: IUpstreamR38Router;
  rebacAuthorizer?: IRebacAuthorizer;
  fallbackTimeoutMs?: number;
  rebacTimeoutMs?: number;
}

export interface TRouteResolution {
  decision: TParetoDecision;
  executionMode: "upstream_r38" | "local_pareto" | "local_fallback";
  fallbackReason?: string;
}

export type TRebacStatus = "allowed" | "degraded_fallback";

const raceWithTimeout = async <T>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout after ${String(timeoutMs)}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

export class R38ThinAdapter {
  private readonly upstreamRouter?: IUpstreamR38Router;
  private readonly rebacAuthorizer?: IRebacAuthorizer;
  private readonly fallbackTimeoutMs: number;
  private readonly rebacTimeoutMs: number;

  public constructor(options: TR38AdapterOptions = {}) {
    this.upstreamRouter = options.upstreamRouter;
    this.rebacAuthorizer = options.rebacAuthorizer;
    const requestedFallback = options.fallbackTimeoutMs ?? 400;
    this.fallbackTimeoutMs = Math.max(10, Math.min(requestedFallback, R22_F10_SES2_FALLBACK_BUDGET_MS - 10));
    this.rebacTimeoutMs = Math.max(10, Math.min(options.rebacTimeoutMs ?? 250, 450));
  }

  public async verifyRebacPermission(input: TRebacCheckInput): Promise<TRebacStatus> {
    if (!this.rebacAuthorizer) {
      return "allowed";
    }
    let decision: "allow" | "deny";
    try {
      decision = await raceWithTimeout(this.rebacAuthorizer.checkPermission(input), this.rebacTimeoutMs);
    } catch {
      return "degraded_fallback";
    }
    if (decision === "deny") {
      throw new RebacPermissionDeniedError(input.subjectId, input.permission);
    }
    return "allowed";
  }

  public async resolveRoute(input: TUpstreamRouteInput): Promise<TRouteResolution> {
    const localDecision = routeWithPareto(input.candidates, input.routingProfile, input.constraints);
    if (!this.upstreamRouter) {
      return { decision: localDecision, executionMode: "local_pareto" };
    }

    try {
      const upstream = await raceWithTimeout(this.upstreamRouter.route(input), this.fallbackTimeoutMs);
      const matched = localDecision.paretoFrontier.find(
        (candidate) => candidate.modelId === upstream.selectedModelId
      );
      if (matched) {
        return {
          decision: { ...localDecision, selected: matched },
          executionMode: "upstream_r38",
        };
      }
      return {
        decision: localDecision,
        executionMode: "local_fallback",
        fallbackReason: `Upstream model '${upstream.selectedModelId}' outside eligible Pareto frontier`,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "R38 upstream router unavailable";
      return {
        decision: localDecision,
        executionMode: "local_fallback",
        fallbackReason: reason,
      };
    }
  }
}
