import { CLOUDEVENT_TYPE, CONTRACT_ID, CONTRACT_TIER, FEATURE_ID, STORAGE_MODEL } from "./types";
import type {
  CloudEventEnvelope,
  DlpAction,
  DlpCategory,
  DlpFinding,
  DlpScanResult,
  ModelProfile,
  ParetoCandidateScore,
  ParetoWeights,
  RoutePromptInput,
  RouterMetrics,
  RoutingPriority,
  RoutingTraceRecord,
  TenantRouterPolicy,
  TenantRouterSummary,
  UpdatePolicyInput,
} from "./types";

const DEFAULT_TOKEN_BUDGET_CEILING = 100_000;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const DEFAULT_DLP_CATEGORIES: readonly DlpCategory[] = ["api_key", "email", "ssn", "credit_card"];

const DEFAULT_PARETO_WEIGHTS: ParetoWeights = {
  costWeight: 0.25,
  latencyWeight: 0.25,
  qualityWeight: 0.5,
};

const PRIORITY_WEIGHT_PRESETS: Readonly<Record<RoutingPriority, ParetoWeights>> = {
  cost: { costWeight: 0.7, latencyWeight: 0.2, qualityWeight: 0.1 },
  latency: { costWeight: 0.2, latencyWeight: 0.7, qualityWeight: 0.1 },
  quality: { costWeight: 0.1, latencyWeight: 0.1, qualityWeight: 0.8 },
  balanced: DEFAULT_PARETO_WEIGHTS,
};

export const MODEL_CATALOG: readonly ModelProfile[] = [
  {
    id: "local_fast",
    provider: "meridian-local",
    modelName: "meridian-local-deterministic-v1",
    costPer1kTokensUsd: 0.0005,
    latencyMsP50: 45,
    qualityScore: 0.72,
    egressMode: "zero_egress_local",
  },
  {
    id: "balanced_cloud",
    provider: "openai-compatible",
    modelName: "meridian-balanced-v1",
    costPer1kTokensUsd: 0.003,
    latencyMsP50: 220,
    qualityScore: 0.86,
    egressMode: "cloud",
  },
  {
    id: "frontier_reasoning",
    provider: "openai-compatible",
    modelName: "meridian-frontier-r1",
    costPer1kTokensUsd: 0.015,
    latencyMsP50: 780,
    qualityScore: 0.97,
    egressMode: "cloud",
  },
];

interface DlpRule {
  readonly category: DlpCategory;
  readonly pattern: RegExp;
  readonly redactionToken: string;
}

const DLP_RULES: readonly DlpRule[] = [
  {
    category: "api_key",
    pattern: /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g,
    redactionToken: "[REDACTED_API_KEY]",
  },
  {
    category: "email",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    redactionToken: "[REDACTED_EMAIL]",
  },
  {
    category: "ssn",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    redactionToken: "[REDACTED_SSN]",
  },
  {
    category: "credit_card",
    pattern: /\b(?:\d{4}[- ]?){3}\d{4}\b/g,
    redactionToken: "[REDACTED_CREDIT_CARD]",
  },
];

export class RouterServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = "RouterServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function computeFnv1aDigest(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, "0")}`;
}

function applyDlpRule(
  text: string,
  rule: DlpRule,
  shouldRedact: boolean
): { readonly text: string; readonly finding: DlpFinding | null } {
  const matches = text.match(rule.pattern);
  if (!matches || matches.length === 0) {
    return { text, finding: null };
  }
  const nextText = shouldRedact ? text.replace(rule.pattern, rule.redactionToken) : text;
  return {
    text: nextText,
    finding: {
      category: rule.category,
      count: matches.length,
      redactionToken: rule.redactionToken,
    },
  };
}

export function scanAndRedactPrompt(
  prompt: string,
  enabledCategories: readonly DlpCategory[],
  dlpAction: DlpAction
): DlpScanResult {
  const enabledSet = new Set<DlpCategory>(enabledCategories);
  const shouldRedact = dlpAction !== "allow";
  let currentText = prompt;
  const findings: DlpFinding[] = [];
  let totalFindings = 0;

  for (const rule of DLP_RULES) {
    if (!enabledSet.has(rule.category)) {
      continue;
    }
    const result = applyDlpRule(currentText, rule, shouldRedact);
    currentText = result.text;
    if (result.finding) {
      findings.push(result.finding);
      totalFindings += result.finding.count;
    }
  }

  return {
    sanitizedPrompt: currentText,
    findings,
    totalFindings,
    blocked: dlpAction === "block" && totalFindings > 0,
  };
}

function normalizeWeights(weights: ParetoWeights): ParetoWeights {
  const total = weights.costWeight + weights.latencyWeight + weights.qualityWeight;
  if (total <= 0) {
    return DEFAULT_PARETO_WEIGHTS;
  }
  return {
    costWeight: weights.costWeight / total,
    latencyWeight: weights.latencyWeight / total,
    qualityWeight: weights.qualityWeight / total,
  };
}

function getMetricBounds(candidates: readonly ModelProfile[]): {
  readonly minCost: number;
  readonly maxCost: number;
  readonly minLatency: number;
  readonly maxLatency: number;
  readonly minQuality: number;
  readonly maxQuality: number;
} {
  const costs = candidates.map((m) => m.costPer1kTokensUsd);
  const latencies = candidates.map((m) => m.latencyMsP50);
  const qualities = candidates.map((m) => m.qualityScore);
  return {
    minCost: Math.min(...costs),
    maxCost: Math.max(...costs),
    minLatency: Math.min(...latencies),
    maxLatency: Math.max(...latencies),
    minQuality: Math.min(...qualities),
    maxQuality: Math.max(...qualities),
  };
}

function normalizeInverse(value: number, min: number, max: number): number {
  if (max === min) {
    return 1;
  }
  return (max - value) / (max - min);
}

function normalizeDirect(value: number, min: number, max: number): number {
  if (max === min) {
    return 1;
  }
  return (value - min) / (max - min);
}

export function rankModelRoutes(
  weights: ParetoWeights,
  degradedMode: boolean
): readonly ParetoCandidateScore[] {
  const candidates = degradedMode
    ? MODEL_CATALOG.filter((m) => m.egressMode === "zero_egress_local")
    : MODEL_CATALOG;
  const normalized = normalizeWeights(weights);
  const bounds = getMetricBounds(candidates);

  const scored: ParetoCandidateScore[] = candidates.map((model) => {
    const costScore = normalizeInverse(model.costPer1kTokensUsd, bounds.minCost, bounds.maxCost);
    const latencyScore = normalizeInverse(model.latencyMsP50, bounds.minLatency, bounds.maxLatency);
    const qualityScore = normalizeDirect(model.qualityScore, bounds.minQuality, bounds.maxQuality);
    const rawScore =
      costScore * normalized.costWeight +
      latencyScore * normalized.latencyWeight +
      qualityScore * normalized.qualityWeight;
    return {
      routeId: model.id,
      score: Math.round(rawScore * 10_000) / 10_000,
      costPer1kTokensUsd: model.costPer1kTokensUsd,
      latencyMsP50: model.latencyMsP50,
      qualityScore: model.qualityScore,
    };
  });

  return scored.toSorted((a, b) => b.score - a.score || a.routeId.localeCompare(b.routeId));
}

function resolveWeights(policy: TenantRouterPolicy, input: RoutePromptInput): ParetoWeights {
  if (input.preferredWeights) {
    return input.preferredWeights;
  }
  if (input.priority) {
    return PRIORITY_WEIGHT_PRESETS[input.priority];
  }
  return policy.paretoWeights;
}

function findModelProfile(routeId: ModelProfile["id"]): ModelProfile {
  const found = MODEL_CATALOG.find((m) => m.id === routeId);
  if (found) {
    return found;
  }
  const fallback = MODEL_CATALOG[0];
  if (!fallback) {
    throw new RouterServiceError("MODEL_CATALOG_EMPTY", 500, "Model catalog is empty");
  }
  return fallback;
}

function buildCloudEvent(params: {
  readonly tenantId: string;
  readonly traceId: string;
  readonly routeId: ModelProfile["id"];
  readonly traceDigest: string;
  readonly dlpFindingsCount: number;
  readonly blocked: boolean;
  readonly degradedMode: boolean;
  readonly estimatedTokens: number;
  readonly createdAt: string;
}): CloudEventEnvelope {
  return {
    specversion: "1.0",
    type: CLOUDEVENT_TYPE,
    source: `/meridian/r22/${FEATURE_ID.toLowerCase()}/ai-router`,
    id: `evt-${params.traceId}`,
    time: params.createdAt,
    subject: `tenant/${params.tenantId}/trace/${params.traceId}`,
    datacontenttype: "application/json",
    data: {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractId: CONTRACT_ID,
      storageModel: STORAGE_MODEL,
      tenantId: params.tenantId,
      traceId: params.traceId,
      routeId: params.routeId,
      traceDigest: params.traceDigest,
      dlpFindingsCount: params.dlpFindingsCount,
      blocked: params.blocked,
      degradedMode: params.degradedMode,
      estimatedTokens: params.estimatedTokens,
    },
  };
}

function computeTenantMetrics(
  traces: readonly RoutingTraceRecord[],
  policy: TenantRouterPolicy
): RouterMetrics {
  let totalDlpBlocked = 0;
  let totalDlpRedacted = 0;
  let totalDlpFindings = 0;
  let tokensUsed = 0;
  let degradedRoutesCount = 0;

  for (const trace of traces) {
    tokensUsed += trace.estimatedTokens;
    if (trace.degradedMode) {
      degradedRoutesCount += 1;
    }
    const findingsCount = trace.dlpFindings.reduce((acc, f) => acc + f.count, 0);
    totalDlpFindings += findingsCount;
    if (trace.dlpBlocked) {
      totalDlpBlocked += 1;
    } else if (findingsCount > 0) {
      totalDlpRedacted += 1;
    }
  }

  return {
    totalTraces: traces.length,
    totalDlpBlocked,
    totalDlpRedacted,
    totalDlpFindings,
    tokensUsed,
    tokenBudgetCeiling: policy.tokenBudgetCeiling,
    remainingTokenBudget: Math.max(0, policy.tokenBudgetCeiling - tokensUsed),
    degradedRoutesCount,
  };
}

export class UnifiedAiRouterService {
  private readonly policies = new Map<string, TenantRouterPolicy>();
  private readonly tracesByTenant = new Map<string, RoutingTraceRecord[]>();
  private sequence = 0;

  getOrCreatePolicy(tenantId: string): TenantRouterPolicy {
    const existing = this.policies.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantRouterPolicy = {
      tenantId,
      tokenBudgetCeiling: DEFAULT_TOKEN_BUDGET_CEILING,
      dlpAction: "redact",
      enabledDlpCategories: DEFAULT_DLP_CATEGORIES,
      paretoWeights: DEFAULT_PARETO_WEIGHTS,
      degradedMode: false,
      updatedAt: new Date().toISOString(),
    };
    this.policies.set(tenantId, created);
    return created;
  }

  updatePolicy(tenantId: string, input: UpdatePolicyInput): TenantRouterPolicy {
    const current = this.getOrCreatePolicy(tenantId);
    const updated: TenantRouterPolicy = {
      tenantId,
      tokenBudgetCeiling: input.tokenBudgetCeiling ?? current.tokenBudgetCeiling,
      dlpAction: input.dlpAction ?? current.dlpAction,
      enabledDlpCategories: input.enabledDlpCategories ?? current.enabledDlpCategories,
      paretoWeights: input.paretoWeights ?? current.paretoWeights,
      degradedMode: current.degradedMode,
      updatedAt: new Date().toISOString(),
    };
    this.policies.set(tenantId, updated);
    return updated;
  }

  setDegradedMode(tenantId: string, enabled: boolean): TenantRouterPolicy {
    const current = this.getOrCreatePolicy(tenantId);
    const updated: TenantRouterPolicy = {
      tenantId: current.tenantId,
      tokenBudgetCeiling: current.tokenBudgetCeiling,
      dlpAction: current.dlpAction,
      enabledDlpCategories: current.enabledDlpCategories,
      paretoWeights: current.paretoWeights,
      degradedMode: enabled,
      updatedAt: new Date().toISOString(),
    };
    this.policies.set(tenantId, updated);
    return updated;
  }

  routePrompt(actorId: string, tenantId: string, input: RoutePromptInput): RoutingTraceRecord {
    const policy = this.getOrCreatePolicy(tenantId);
    const dlpScan = scanAndRedactPrompt(input.prompt, policy.enabledDlpCategories, policy.dlpAction);
    const estimatedTokens =
      input.estimatedTokens ?? Math.max(1, Math.ceil(dlpScan.sanitizedPrompt.length / 4));
    const currentTraces = this.tracesByTenant.get(tenantId) ?? [];
    const tokensUsed = currentTraces.reduce((sum, t) => sum + t.estimatedTokens, 0);

    if (tokensUsed + estimatedTokens > policy.tokenBudgetCeiling) {
      throw new RouterServiceError(
        "TOKEN_BUDGET_EXCEEDED",
        429,
        `Tenant ${tenantId} token budget ceiling (${policy.tokenBudgetCeiling}) exceeded`
      );
    }

    const weights = resolveWeights(policy, input);
    const ranking = rankModelRoutes(weights, policy.degradedMode);
    const topRoute = ranking[0];
    const selectedProfile = findModelProfile(topRoute ? topRoute.routeId : "local_fast");
    const createdAt = new Date().toISOString();
    this.sequence += 1;
    const traceId = `trc-${tenantId}-${this.sequence}`;
    const digestPayload = [
      FEATURE_ID,
      tenantId,
      selectedProfile.id,
      String(policy.degradedMode),
      dlpScan.sanitizedPrompt,
      String(estimatedTokens),
    ].join("|");
    const traceDigest = computeFnv1aDigest(digestPayload);
    const estimatedCostUsd =
      Math.round((estimatedTokens / 1000) * selectedProfile.costPer1kTokensUsd * 1_000_000) / 1_000_000;

    const record: RoutingTraceRecord = {
      traceId,
      tenantId,
      actorId,
      storageModel: STORAGE_MODEL,
      featureId: FEATURE_ID,
      contractId: CONTRACT_ID,
      selectedRoute: selectedProfile.id,
      modelName: selectedProfile.modelName,
      egressMode: selectedProfile.egressMode,
      degradedMode: policy.degradedMode,
      sanitizedPrompt: dlpScan.sanitizedPrompt,
      estimatedTokens,
      estimatedCostUsd,
      dlpFindings: dlpScan.findings,
      dlpBlocked: dlpScan.blocked,
      paretoRanking: ranking,
      traceDigest,
      cloudEvent: buildCloudEvent({
        tenantId,
        traceId,
        routeId: selectedProfile.id,
        traceDigest,
        dlpFindingsCount: dlpScan.totalFindings,
        blocked: dlpScan.blocked,
        degradedMode: policy.degradedMode,
        estimatedTokens,
        createdAt,
      }),
      createdAt,
    };

    this.tracesByTenant.set(tenantId, [...currentTraces, record]);
    return record;
  }

  getSummary(tenantId: string): TenantRouterSummary {
    const policy = this.getOrCreatePolicy(tenantId);
    const traces = this.tracesByTenant.get(tenantId) ?? [];
    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractId: CONTRACT_ID,
      storageModel: STORAGE_MODEL,
      tenantId,
      policy,
      traces,
      metrics: computeTenantMetrics(traces, policy),
    };
  }

  deleteTrace(tenantId: string, traceId: string): { readonly deleted: boolean; readonly traceId: string } {
    const traces = this.tracesByTenant.get(tenantId) ?? [];
    const remaining = traces.filter((t) => t.traceId !== traceId);
    if (remaining.length === traces.length) {
      return { deleted: false, traceId };
    }
    this.tracesByTenant.set(tenantId, remaining);
    return { deleted: true, traceId };
  }

  reset(): void {
    this.policies.clear();
    this.tracesByTenant.clear();
    this.sequence = 0;
  }
}

export function createUnifiedAiRouterService(): UnifiedAiRouterService {
  return new UnifiedAiRouterService();
}

export const defaultUnifiedAiRouterService = createUnifiedAiRouterService();
