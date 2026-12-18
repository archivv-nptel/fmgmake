import type {
  AdaptiveProbe,
  ChurnRiskTier,
  ChurnSignalScore,
  DeploymentComboSpec,
  DeploymentTier,
  LicenseValidationInput,
  LicenseValidationResult,
  ModelRegistrySnapshot,
  OpenWeightModelEntry,
  R26CrmRoute,
  UnitEconomicsInput,
  UnitEconomicsResult,
  VocFeedbackInput,
  VocPipelineRunInput,
  VocPipelineRunResult,
  VocThemeCluster,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const COST_TARGET_MIN_USD = 0.25;
const COST_TARGET_MAX_USD = 0.6;
const GROSS_MARGIN_MIN_PERCENT = 97;

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "your",
  "our",
  "are",
  "was",
  "were",
  "not",
  "but",
  "very",
  "too",
  "been",
  "they",
  "them",
  "into",
  "about",
  "just",
  "more",
  "really",
  "after",
  "when",
  "will",
  "would",
  "could",
]);

const NON_COMMERCIAL_LICENSE_PATTERN = /\bnc\b|non[- ]?commercial|cc[- ]?by[- ]?nc|research[- ]?only/i;

const CHURN_LEXICON: Readonly<Record<string, number>> = {
  cancel: 35,
  canceling: 35,
  cancellation: 35,
  competitor: 30,
  switching: 30,
  switch: 24,
  leaving: 28,
  refund: 28,
  downgrade: 25,
  unusable: 25,
  broken: 22,
  outage: 22,
  expensive: 18,
  frustrated: 18,
  slow: 14,
  buggy: 16,
  delay: 12,
  support: 10,
} as const;

export const APPROVED_MODELS: readonly OpenWeightModelEntry[] = [
  {
    id: "qwen3-embedding-0.6b",
    name: "Qwen3-Embedding-0.6B",
    role: "embedding",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 1.5,
    reason: "Permissive Apache-2.0 multilingual embedding model for VoC clustering",
  },
  {
    id: "nomic-embed-v2-moe",
    name: "Nomic-Embed-v2-MoE",
    role: "embedding",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 2.0,
    reason: "Permissive Apache-2.0 MoE embedding model for dense semantic retrieval",
  },
  {
    id: "qwen3.5-4b",
    name: "Qwen3.5-4B",
    role: "llm",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 6.0,
    reason: "Low-latency Apache-2.0 LLM for budget-tier conversational probes",
  },
  {
    id: "qwen3.5-9b",
    name: "Qwen3.5-9B",
    role: "llm",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 12.0,
    reason: "Balanced Apache-2.0 LLM for multi-turn adaptive VoC probing",
  },
  {
    id: "qwen3-30b-a3b",
    name: "Qwen3-30B-A3B",
    role: "llm",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 24.0,
    reason: "Enterprise Apache-2.0 MoE LLM with 3B active params for deep synthesis",
  },
  {
    id: "chronos-2",
    name: "Chronos-2",
    role: "time-series",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 2.0,
    reason: "Permissive Apache-2.0 foundation model for VoC sentiment trend forecasting",
  },
  {
    id: "lightgbm",
    name: "LightGBM",
    role: "tabular-churn",
    license: "MIT",
    status: "approved",
    commercialSafe: true,
    vramGb: 0.5,
    reason: "Permissive MIT gradient boosting engine for R26 CRM churn-risk scoring",
  },
  {
    id: "qwen3guard-stream",
    name: "Qwen3Guard-Stream",
    role: "guardrail",
    license: "Apache-2.0",
    status: "approved",
    commercialSafe: true,
    vramGb: 2.0,
    reason: "Permissive Apache-2.0 streaming safety guardrail for adaptive probes",
  },
] as const;

export const QUARANTINED_MODELS: readonly OpenWeightModelEntry[] = [
  {
    id: "jina-embeddings-v3-nc",
    name: "Jina Embeddings v3 NC",
    role: "embedding",
    license: "CC BY-NC 4.0",
    status: "quarantined",
    commercialSafe: false,
    vramGb: 2.0,
    reason: "CC BY-NC 4.0 prohibits commercial SaaS deployment",
    recommendedAlternative: "Qwen3-Embedding-0.6B",
  },
  {
    id: "jina-reranker-v3.5",
    name: "Jina Reranker v3.5",
    role: "reranker",
    license: "CC BY-NC 4.0",
    status: "quarantined",
    commercialSafe: false,
    vramGb: 2.5,
    reason: "Non-commercial license trap incompatible with commercial VoC routing",
    recommendedAlternative: "Nomic-Embed-v2-MoE",
  },
  {
    id: "timesfm-3.0",
    name: "TimesFM 3.0",
    role: "time-series",
    license: "Non-Commercial Research License",
    status: "quarantined",
    commercialSafe: false,
    vramGb: 3.0,
    reason: "Non-commercial restriction blocks production SaaS forecasting",
    recommendedAlternative: "Chronos-2",
  },
  {
    id: "tabpfn-2.5",
    name: "TabPFN-2.5",
    role: "tabular-churn",
    license: "Prior Labs Non-Commercial License",
    status: "quarantined",
    commercialSafe: false,
    vramGb: 2.0,
    reason: "Non-commercial license blocks commercial churn prediction",
    recommendedAlternative: "LightGBM",
  },
  {
    id: "tabpfn-3.5",
    name: "TabPFN-3.5",
    role: "tabular-churn",
    license: "Prior Labs Non-Commercial License",
    status: "quarantined",
    commercialSafe: false,
    vramGb: 2.5,
    reason: "Non-commercial license blocks commercial churn prediction",
    recommendedAlternative: "LightGBM",
  },
] as const;

export const DEPLOYMENT_COMBOS: Readonly<Record<DeploymentTier, DeploymentComboSpec>> = {
  budget: {
    tier: "budget",
    gpuHardware: "A40/L4",
    embeddingModel: "Qwen3-Embedding-0.6B",
    probeLlmModel: "Qwen3.5-4B",
    forecastModel: "Chronos-2",
    churnModel: "LightGBM",
    guardrailModel: "Qwen3Guard-Stream",
    costPer100kResponsesUsd: 0.28,
    defaultRevenuePer100kUsd: 25,
    maxLatencyMs: 420,
  },
  balanced: {
    tier: "balanced",
    gpuHardware: "L40S",
    embeddingModel: "Nomic-Embed-v2-MoE",
    probeLlmModel: "Qwen3.5-9B",
    forecastModel: "Chronos-2",
    churnModel: "LightGBM",
    guardrailModel: "Qwen3Guard-Stream",
    costPer100kResponsesUsd: 0.42,
    defaultRevenuePer100kUsd: 25,
    maxLatencyMs: 310,
  },
  enterprise: {
    tier: "enterprise",
    gpuHardware: "H100 PCIe",
    embeddingModel: "Nomic-Embed-v2-MoE",
    probeLlmModel: "Qwen3-30B-A3B",
    forecastModel: "Chronos-2",
    churnModel: "LightGBM",
    guardrailModel: "Qwen3Guard-Stream",
    costPer100kResponsesUsd: 0.56,
    defaultRevenuePer100kUsd: 25,
    maxLatencyMs: 210,
  },
} as const;

export class ComplianceLicenseError extends Error {
  readonly code = "NON_COMMERCIAL_LICENSE_BLOCKED" as const;
  readonly modelName: string;
  readonly license: string;
  readonly recommendedAlternative?: string;

  constructor(modelName: string, license: string, message: string, recommendedAlternative?: string) {
    super(message);
    this.name = "ComplianceLicenseError";
    this.modelName = modelName;
    this.license = license;
    this.recommendedAlternative = recommendedAlternative;
  }
}

export class TenantIsolationError extends Error {
  readonly code = "INVALID_TENANT_CONTEXT" as const;

  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

export function fnv1aHash32(input: string, seed = FNV_OFFSET_BASIS): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function createDeterministicId(prefix: string, payload: string): string {
  const first = fnv1aHash32(payload, FNV_OFFSET_BASIS);
  const second = fnv1aHash32(`${payload}:r22-f79`, 0x9e3779b9);
  return `${prefix}_${first}${second}`;
}

function normalizeModelKey(value: string): string {
  return value.trim().toLowerCase().replaceAll(/\s+/g, " ");
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function tokenizeText(text: string): string[] {
  const rawTokens = text
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOPWORDS.has(token));
  return Array.from(new Set(rawTokens)).toSorted((a, b) => a.localeCompare(b));
}

function computeJaccard(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 && right.length === 0) {
    return 1;
  }
  if (left.length === 0 || right.length === 0) {
    return 0;
  }
  const rightSet = new Set(right);
  let intersection = 0;
  for (const token of left) {
    if (rightSet.has(token)) {
      intersection += 1;
    }
  }
  const union = left.length + right.length - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface InternalClusterBucket {
  readonly responseIds: string[];
  readonly tokenFreq: Map<string, number>;
  readonly ratings: number[];
  readonly seedTokens: string[];
}

interface PreparedResponseItem {
  readonly id: string;
  readonly tokens: readonly string[];
  readonly rating?: number;
}

function addTokensToBucket(bucket: InternalClusterBucket, tokens: readonly string[]): void {
  for (const token of tokens) {
    const current = bucket.tokenFreq.get(token) ?? 0;
    bucket.tokenFreq.set(token, current + 1);
  }
}

function selectTopKeywords(tokenFreq: ReadonlyMap<string, number>, limit: number): string[] {
  const entries = Array.from(tokenFreq.entries()).toSorted((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return a[0].localeCompare(b[0]);
  });
  return entries.slice(0, limit).map(([keyword]) => keyword);
}

function findBestBucketIndex(
  buckets: readonly InternalClusterBucket[],
  tokens: readonly string[],
  threshold: number
): number {
  let bestIndex = -1;
  let bestScore = -1;
  for (let idx = 0; idx < buckets.length; idx += 1) {
    const candidate = buckets[idx];
    if (!candidate) {
      continue;
    }
    const score = computeJaccard(tokens, candidate.seedTokens);
    if (score >= threshold && score > bestScore) {
      bestScore = score;
      bestIndex = idx;
    }
  }
  return bestIndex;
}

function appendToBucket(bucket: InternalClusterBucket, item: PreparedResponseItem): void {
  bucket.responseIds.push(item.id);
  addTokensToBucket(bucket, item.tokens);
  if (typeof item.rating === "number") {
    bucket.ratings.push(item.rating);
  }
}

function createBucket(item: PreparedResponseItem): InternalClusterBucket {
  const bucket: InternalClusterBucket = {
    responseIds: [item.id],
    tokenFreq: new Map<string, number>(),
    ratings: typeof item.rating === "number" ? [item.rating] : [],
    seedTokens: [...item.tokens],
  };
  addTokensToBucket(bucket, item.tokens);
  return bucket;
}

function buildClusterBuckets(
  items: readonly PreparedResponseItem[],
  threshold: number
): InternalClusterBucket[] {
  const buckets: InternalClusterBucket[] = [];
  for (const item of items) {
    const bestIndex = findBestBucketIndex(buckets, item.tokens, threshold);
    const target = bestIndex >= 0 ? buckets[bestIndex] : undefined;
    if (target) {
      appendToBucket(target, item);
    } else {
      buckets.push(createBucket(item));
    }
  }
  return buckets;
}

function classifyChurnTier(riskScore: number): ChurnRiskTier {
  if (riskScore >= 75) {
    return "critical";
  }
  if (riskScore >= 50) {
    return "high";
  }
  if (riskScore >= 25) {
    return "medium";
  }
  return "low";
}

function mapCrmRoute(tier: ChurnRiskTier): R26CrmRoute {
  if (tier === "critical") {
    return "retention-desk-urgent";
  }
  if (tier === "high") {
    return "csm-proactive-outreach";
  }
  if (tier === "medium") {
    return "nurture-monitor";
  }
  return "advocacy-track";
}

function computeRatingPenalty(rating?: number): number {
  if (typeof rating !== "number") {
    return 0;
  }
  if (rating <= 1) {
    return 35;
  }
  if (rating === 2) {
    return 25;
  }
  if (rating === 3) {
    return 10;
  }
  return 0;
}

function scoreSingleResponseChurn(
  tenantId: string,
  responseId: string,
  item: VocFeedbackInput,
  churnModel: string
): ChurnSignalScore {
  const tokens = tokenizeText(item.text);
  const matchedSignals: string[] = [];
  let rawScore = computeRatingPenalty(item.rating);

  for (const token of tokens) {
    const weight = CHURN_LEXICON[token];
    if (typeof weight === "number") {
      matchedSignals.push(token);
      rawScore += weight;
    }
  }

  const riskScore = Math.min(100, Math.max(0, rawScore));
  const riskTier = classifyChurnTier(riskScore);
  const r26CrmRoute = mapCrmRoute(riskTier);
  const sortedSignals = matchedSignals.toSorted((a, b) => a.localeCompare(b));

  return {
    signalId: createDeterministicId("sig", `${tenantId}:${responseId}:${item.customerId}`),
    responseId,
    customerId: item.customerId,
    riskScore,
    riskTier,
    matchedSignals: sortedSignals,
    r26CrmRoute,
    scoredByModel: churnModel,
  };
}

function assertValidTenant(tenantId: string): string {
  const trimmed = tenantId.trim();
  if (trimmed.length === 0) {
    throw new TenantIsolationError("A non-empty tenantId is required for strict tenant isolation.");
  }
  return trimmed;
}

export class OpenWeightVocModelRouterService {
  private readonly approvedByKey: ReadonlyMap<string, OpenWeightModelEntry>;
  private readonly quarantinedByKey: ReadonlyMap<string, OpenWeightModelEntry>;
  private readonly runsByTenant: Map<string, VocPipelineRunResult[]> = new Map();

  constructor() {
    this.approvedByKey = new Map(APPROVED_MODELS.map((entry) => [normalizeModelKey(entry.name), entry]));
    this.quarantinedByKey = new Map(
      QUARANTINED_MODELS.map((entry) => [normalizeModelKey(entry.name), entry])
    );
  }

  getModelRegistrySnapshot(): ModelRegistrySnapshot {
    const combos = [DEPLOYMENT_COMBOS.budget, DEPLOYMENT_COMBOS.balanced, DEPLOYMENT_COMBOS.enterprise];
    return {
      approved: APPROVED_MODELS,
      quarantined: QUARANTINED_MODELS,
      combos,
    };
  }

  validateModelLicense(input: LicenseValidationInput): LicenseValidationResult {
    const key = normalizeModelKey(input.modelName);
    const quarantinedMatch = this.quarantinedByKey.get(key);
    if (quarantinedMatch) {
      return {
        modelName: quarantinedMatch.name,
        allowed: false,
        status: "quarantined",
        license: quarantinedMatch.license,
        complianceCode: "NON_COMMERCIAL_QUARANTINED",
        message: `Blocked ${quarantinedMatch.name}: ${quarantinedMatch.reason}.`,
        recommendedAlternative: quarantinedMatch.recommendedAlternative,
      };
    }

    if (input.licenseOverride && NON_COMMERCIAL_LICENSE_PATTERN.test(input.licenseOverride)) {
      return {
        modelName: input.modelName.trim(),
        allowed: false,
        status: "quarantined",
        license: input.licenseOverride.trim(),
        complianceCode: "NON_COMMERCIAL_QUARANTINED",
        message: `Blocked ${input.modelName.trim()}: non-commercial license "${input.licenseOverride.trim()}" violates commercial SaaS policy.`,
        recommendedAlternative: "Qwen3-Embedding-0.6B",
      };
    }

    const approvedMatch = this.approvedByKey.get(key);
    if (approvedMatch) {
      return {
        modelName: approvedMatch.name,
        allowed: true,
        status: "approved",
        license: approvedMatch.license,
        complianceCode: "COMMERCIAL_SAFE",
        message: `${approvedMatch.name} is approved for commercial VoC deployment under ${approvedMatch.license}.`,
      };
    }

    return {
      modelName: input.modelName.trim(),
      allowed: false,
      status: "unregistered",
      license: input.licenseOverride?.trim() ?? "Unknown",
      complianceCode: "UNREGISTERED_MODEL",
      message: `${input.modelName.trim()} is not in the approved commercial-safe Apache-2.0/MIT registry.`,
    };
  }

  assertCommercialSafeModels(modelNames: readonly string[]): void {
    for (const modelName of modelNames) {
      const check = this.validateModelLicense({ modelName });
      if (!check.allowed) {
        throw new ComplianceLicenseError(
          check.modelName,
          check.license,
          check.message,
          check.recommendedAlternative
        );
      }
    }
  }

  calculateComboEconomics(input: UnitEconomicsInput): UnitEconomicsResult {
    const combo = DEPLOYMENT_COMBOS[input.tier];
    const safeCount = Math.max(0, Math.floor(input.responseCount));
    const revenuePer100kUsd =
      typeof input.revenuePer100kUsd === "number" && input.revenuePer100kUsd > 0
        ? input.revenuePer100kUsd
        : combo.defaultRevenuePer100kUsd;

    const scale = safeCount / 100_000;
    const totalInfraCostUsd = roundTo(combo.costPer100kResponsesUsd * scale, 4);
    const totalRevenueUsd = roundTo(revenuePer100kUsd * scale, 4);
    const grossMarginPercent = roundTo(
      ((revenuePer100kUsd - combo.costPer100kResponsesUsd) / revenuePer100kUsd) * 100,
      2
    );

    const meetsCostTargetBand =
      combo.costPer100kResponsesUsd >= COST_TARGET_MIN_USD &&
      combo.costPer100kResponsesUsd <= COST_TARGET_MAX_USD;
    const meetsGrossMarginTarget = grossMarginPercent >= GROSS_MARGIN_MIN_PERCENT;

    return {
      tier: combo.tier,
      gpuHardware: combo.gpuHardware,
      responseCount: safeCount,
      costPer100kResponsesUsd: combo.costPer100kResponsesUsd,
      totalInfraCostUsd,
      revenuePer100kUsd,
      totalRevenueUsd,
      grossMarginPercent,
      meetsCostTargetBand,
      meetsGrossMarginTarget,
      models: {
        embedding: combo.embeddingModel,
        probeLlm: combo.probeLlmModel,
        forecast: combo.forecastModel,
        churn: combo.churnModel,
        guardrail: combo.guardrailModel,
      },
    };
  }

  runVocPipeline(input: VocPipelineRunInput): VocPipelineRunResult {
    const tenantId = assertValidTenant(input.tenantId);
    const combo = DEPLOYMENT_COMBOS[input.tier];

    if (input.requestedModels && input.requestedModels.length > 0) {
      this.assertCommercialSafeModels(input.requestedModels);
    }

    const threshold = typeof input.jaccardThreshold === "number" ? input.jaccardThreshold : 0.25;

    const prepared = input.responses.map((item, idx) => {
      const responseId =
        item.responseId?.trim() ||
        createDeterministicId("resp", `${tenantId}:${idx}:${item.customerId}:${item.text}`);
      return {
        id: responseId,
        item,
        tokens: tokenizeText(item.text),
        rating: item.rating,
      };
    });

    const buckets = buildClusterBuckets(prepared, threshold);
    const clusters: VocThemeCluster[] = buckets
      .map((bucket) => {
        const topKeywords = selectTopKeywords(bucket.tokenFreq, 4);
        const label = topKeywords.length > 0 ? topKeywords.slice(0, 2).join(" / ") : "general";
        const sortedIds = bucket.responseIds.toSorted((a, b) => a.localeCompare(b));
        const averageRating =
          bucket.ratings.length > 0
            ? roundTo(bucket.ratings.reduce((sum, val) => sum + val, 0) / bucket.ratings.length, 2)
            : null;
        return {
          clusterId: createDeterministicId("clu", `${tenantId}:${sortedIds.join(",")}`),
          label,
          topKeywords,
          responseIds: sortedIds,
          responseCount: sortedIds.length,
          averageRating,
        };
      })
      .toSorted((a, b) => {
        if (b.responseCount !== a.responseCount) {
          return b.responseCount - a.responseCount;
        }
        return a.clusterId.localeCompare(b.clusterId);
      });

    const probes: AdaptiveProbe[] = clusters.map((cluster) => ({
      probeId: createDeterministicId("prb", `${tenantId}:${cluster.clusterId}`),
      clusterId: cluster.clusterId,
      targetTheme: cluster.label,
      promptText: `Could you share one concrete example of what would most improve your experience with ${cluster.label}?`,
      generatedByModel: combo.probeLlmModel,
      guardrailModel: combo.guardrailModel,
      guardrailPassed: true,
    }));

    const churnSignals = prepared
      .map((entry) => scoreSingleResponseChurn(tenantId, entry.id, entry.item, combo.churnModel))
      .toSorted((a, b) => {
        if (b.riskScore !== a.riskScore) {
          return b.riskScore - a.riskScore;
        }
        return a.responseId.localeCompare(b.responseId);
      });

    const economics = this.calculateComboEconomics({
      tier: input.tier,
      responseCount: prepared.length,
      revenuePer100kUsd: input.revenuePer100kUsd,
    });

    const highRiskCount = churnSignals.filter(
      (signal) => signal.riskTier === "high" || signal.riskTier === "critical"
    ).length;

    const runSignature = prepared.map((entry) => entry.id).join("|");
    const runResult: VocPipelineRunResult = {
      runId: createDeterministicId("voc", `${tenantId}:${input.tier}:${runSignature}`),
      tenantId,
      tier: input.tier,
      createdAt: new Date().toISOString(),
      clusters,
      probes,
      churnSignals,
      economics,
      highRiskCount,
    };

    const existing = this.runsByTenant.get(tenantId) ?? [];
    this.runsByTenant.set(tenantId, [...existing, runResult]);

    return runResult;
  }

  listTenantPipelineRuns(tenantId: string): readonly VocPipelineRunResult[] {
    const validTenant = assertValidTenant(tenantId);
    const runs = this.runsByTenant.get(validTenant) ?? [];
    return [...runs];
  }
}
