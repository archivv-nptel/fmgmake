import { CLOUD_EVENT_TYPE, CONTRACT_TIER, FEATURE_ID, P95_SLA_TARGET_MS } from "./types";
import type {
  AnalyzeResponseEventData,
  AnalyzeResponseInput,
  AnalyzeResponseOutcome,
  CloudEventEnvelope,
  ClusterOverview,
  DegradedModeEventData,
  DegradedModeOutcome,
  DeleteClusterEventData,
  DeleteClusterOutcome,
  EnrichmentMode,
  NormalizedTheme,
  RecomputeClustersEventData,
  RecomputeClustersOutcome,
  SentimentPolarity,
  SentimentResult,
  SlaMetrics,
  ThemeCluster,
} from "./types";

const POSITIVE_TERMS = new Set<string>([
  "great",
  "good",
  "excellent",
  "fast",
  "smooth",
  "love",
  "helpful",
  "intuitive",
  "clear",
  "affordable",
  "reliable",
  "responsive",
  "easy",
  "seamless",
  "awesome",
]);

const NEGATIVE_TERMS = new Set<string>([
  "slow",
  "bad",
  "poor",
  "expensive",
  "overpriced",
  "confusing",
  "broken",
  "lag",
  "laggy",
  "unhelpful",
  "frustrating",
  "terrible",
  "buggy",
  "difficult",
  "hard",
  "crash",
]);

const INTENSIFIER_TERMS = new Set<string>(["very", "extremely", "really", "super", "highly"]);

const NEGATOR_TERMS = new Set<string>(["not", "never", "hardly", "barely"]);

const THEME_KEYWORDS: ReadonlyArray<readonly [NormalizedTheme, readonly string[]]> = [
  [
    "pricing",
    ["price", "pricing", "cost", "expensive", "overpriced", "affordable", "plan", "billing", "invoice"],
  ],
  ["performance", ["fast", "slow", "speed", "latency", "lag", "laggy", "crash", "reliable", "load"]],
  ["support", ["support", "agent", "ticket", "help", "helpful", "unhelpful", "response", "responsive"]],
  ["onboarding", ["onboarding", "setup", "install", "getting", "started", "walkthrough", "tutorial"]],
  ["ux", ["ux", "ui", "interface", "design", "intuitive", "confusing", "navigation", "layout", "easy"]],
];

const MAX_SAMPLE_IDS = 5;
const CLOUD_EVENT_SOURCE = "/meridian/r22/real-time-sentiment-theme-clustering";

interface TenantState {
  degradedMode: boolean;
  responses: SentimentResult[];
  clusters: Map<string, ThemeCluster>;
  latencies: number[];
  analyzeIdempotency: Map<string, AnalyzeResponseOutcome>;
  recomputeIdempotency: Map<string, RecomputeClustersOutcome>;
  degradedIdempotency: Map<string, DegradedModeOutcome>;
}

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const unsigned = hash >>> 0;
  return `fnv1a-${unsigned.toString(16).padStart(8, "0")}`;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function clampScore(value: number): number {
  if (value > 1) {
    return 1;
  }
  if (value < -1) {
    return -1;
  }
  return round4(value);
}

export function classifyPolarity(score: number): SentimentPolarity {
  if (score >= 0.15) {
    return "positive";
  }
  if (score <= -0.15) {
    return "negative";
  }
  return "neutral";
}

function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function tokenSentimentWeight(token: string): number {
  if (POSITIVE_TERMS.has(token)) {
    return 1;
  }
  if (NEGATIVE_TERMS.has(token)) {
    return -1;
  }
  return 0;
}

function computeLexiconScore(tokens: readonly string[]): number {
  let sum = 0;
  let hits = 0;
  for (const token of tokens) {
    const weight = tokenSentimentWeight(token);
    if (weight !== 0) {
      sum += weight;
      hits += 1;
    }
  }
  if (hits === 0) {
    return 0;
  }
  return clampScore(sum / hits);
}

function computeR38Score(tokens: readonly string[]): number {
  let sum = 0;
  let hits = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const rawWeight = tokenSentimentWeight(tokens[i]);
    if (rawWeight === 0) {
      continue;
    }
    const prev = i > 0 ? tokens[i - 1] : "";
    let multiplier = 1;
    if (NEGATOR_TERMS.has(prev)) {
      multiplier = -0.85;
    } else if (INTENSIFIER_TERMS.has(prev)) {
      multiplier = 1.25;
    }
    sum += rawWeight * multiplier;
    hits += 1;
  }
  if (hits === 0) {
    return 0;
  }
  return clampScore(sum / hits);
}

function matchesThemeKeywords(tokenSet: ReadonlySet<string>, keywords: readonly string[]): boolean {
  for (const keyword of keywords) {
    if (tokenSet.has(keyword)) {
      return true;
    }
  }
  return false;
}

export function extractNormalizedThemes(tokens: readonly string[]): readonly NormalizedTheme[] {
  const tokenSet = new Set<string>(tokens);
  const matched: NormalizedTheme[] = [];
  for (const [theme, keywords] of THEME_KEYWORDS) {
    if (matchesThemeKeywords(tokenSet, keywords)) {
      matched.push(theme);
    }
  }
  if (matched.length === 0) {
    return ["general"];
  }
  return matched.toSorted((a, b) => a.localeCompare(b));
}

function buildClusterId(tenantId: string, theme: NormalizedTheme): string {
  return `clu-${fnv1aHex(`${tenantId}:${theme}`).slice(6)}`;
}

function buildClusterDigest(
  tenantId: string,
  theme: NormalizedTheme,
  volume: number,
  averageSentiment: number
): string {
  return fnv1aHex(`${tenantId}|${theme}|${String(volume)}|${averageSentiment.toFixed(4)}`);
}

function buildOverviewDigest(tenantId: string, clusters: readonly ThemeCluster[]): string {
  const parts = clusters
    .toSorted((a, b) => a.theme.localeCompare(b.theme))
    .map((cluster) => `${cluster.clusterId}:${cluster.digest}`);
  return fnv1aHex(`${tenantId}|${parts.join(",")}`);
}

function computeSlaMetrics(latencies: readonly number[]): SlaMetrics {
  if (latencies.length === 0) {
    return {
      sampleCount: 0,
      p95LatencyMs: 0,
      slaTargetMs: P95_SLA_TARGET_MS,
      slaCompliant: true,
    };
  }
  const ordered = latencies.toSorted((a, b) => a - b);
  const index = Math.min(ordered.length - 1, Math.ceil(ordered.length * 0.95) - 1);
  const p95LatencyMs = round4(ordered[index]);
  return {
    sampleCount: ordered.length,
    p95LatencyMs,
    slaTargetMs: P95_SLA_TARGET_MS,
    slaCompliant: p95LatencyMs < P95_SLA_TARGET_MS,
  };
}

function createCloudEvent<TData>(subject: string, data: TData, time: string): CloudEventEnvelope<TData> {
  const id = `evt-${fnv1aHex(`${subject}|${time}|${JSON.stringify(data)}`).slice(6)}`;
  return {
    specversion: "1.0",
    id,
    source: CLOUD_EVENT_SOURCE,
    type: CLOUD_EVENT_TYPE,
    subject,
    time,
    data,
  };
}

function createEmptyTenantState(): TenantState {
  return {
    degradedMode: false,
    responses: [],
    clusters: new Map<string, ThemeCluster>(),
    latencies: [],
    analyzeIdempotency: new Map<string, AnalyzeResponseOutcome>(),
    recomputeIdempotency: new Map<string, RecomputeClustersOutcome>(),
    degradedIdempotency: new Map<string, DegradedModeOutcome>(),
  };
}

function buildClusterFromResults(
  tenantId: string,
  theme: NormalizedTheme,
  items: readonly SentimentResult[],
  nowIso: string
): ThemeCluster {
  let scoreSum = 0;
  let positiveCount = 0;
  let neutralCount = 0;
  let negativeCount = 0;

  for (const item of items) {
    scoreSum += item.score;
    if (item.polarity === "positive") {
      positiveCount += 1;
    } else if (item.polarity === "negative") {
      negativeCount += 1;
    } else {
      neutralCount += 1;
    }
  }

  const volume = items.length;
  const averageSentiment = volume > 0 ? clampScore(scoreSum / volume) : 0;
  const sampleResponseIds = items.slice(-MAX_SAMPLE_IDS).map((item) => item.responseId);

  return {
    clusterId: buildClusterId(tenantId, theme),
    tenantId,
    theme,
    volume,
    averageSentiment,
    polarity: classifyPolarity(averageSentiment),
    positiveCount,
    neutralCount,
    negativeCount,
    sampleResponseIds,
    digest: buildClusterDigest(tenantId, theme, volume, averageSentiment),
    updatedAt: nowIso,
  };
}

function computeOverallAverage(responses: readonly SentimentResult[]): number {
  if (responses.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const item of responses) {
    sum += item.score;
  }
  return clampScore(sum / responses.length);
}

export class RealTimeSentimentClusteringService {
  private readonly tenants = new Map<string, TenantState>();

  private getOrCreateTenant(tenantId: string): TenantState {
    const existing = this.tenants.get(tenantId);
    if (existing) {
      return existing;
    }
    const created = createEmptyTenantState();
    this.tenants.set(tenantId, created);
    return created;
  }

  private upsertThemeCluster(
    state: TenantState,
    tenantId: string,
    theme: NormalizedTheme,
    nowIso: string
  ): ThemeCluster {
    const matching = state.responses.filter((item) => item.themes.includes(theme));
    const cluster = buildClusterFromResults(tenantId, theme, matching, nowIso);
    state.clusters.set(cluster.clusterId, cluster);
    return cluster;
  }

  analyzeResponse(input: AnalyzeResponseInput): AnalyzeResponseOutcome {
    const state = this.getOrCreateTenant(input.tenantId);
    if (input.idempotencyKey) {
      const cached = state.analyzeIdempotency.get(input.idempotencyKey);
      if (cached) {
        return {
          featureId: cached.featureId,
          contractTier: cached.contractTier,
          result: cached.result,
          updatedClusters: cached.updatedClusters,
          sla: cached.sla,
          idempotentReplay: true,
          event: cached.event,
        };
      }
    }

    const startMs = Date.now();
    const tokens = tokenize(input.text);
    const enrichmentMode: EnrichmentMode = state.degradedMode ? "lexicon_fallback" : "r38_enriched";
    const score = state.degradedMode ? computeLexiconScore(tokens) : computeR38Score(tokens);
    const polarity = classifyPolarity(score);
    const themes = extractNormalizedThemes(tokens);
    const measuredLatency = Math.max(1, Date.now() - startMs);
    const latencyMs = input.observedLatencyMs ?? measuredLatency;
    const nowIso = new Date().toISOString();

    const result: SentimentResult = {
      responseId: input.responseId,
      surveyId: input.surveyId,
      tenantId: input.tenantId,
      score,
      polarity,
      themes,
      enrichmentMode,
      degradedMode: state.degradedMode,
      latencyMs,
      analyzedAt: nowIso,
    };

    state.responses.push(result);
    state.latencies.push(latencyMs);

    const updatedClusters = themes.map((theme) =>
      this.upsertThemeCluster(state, input.tenantId, theme, nowIso)
    );
    const sla = computeSlaMetrics(state.latencies);
    const event = createCloudEvent<AnalyzeResponseEventData>(
      `tenant/${input.tenantId}/response/${input.responseId}`,
      {
        responseId: input.responseId,
        themes,
        polarity,
        degradedMode: state.degradedMode,
      },
      nowIso
    );

    const outcome: AnalyzeResponseOutcome = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      result,
      updatedClusters,
      sla,
      idempotentReplay: false,
      event,
    };

    if (input.idempotencyKey) {
      state.analyzeIdempotency.set(input.idempotencyKey, outcome);
    }
    return outcome;
  }

  recomputeClusters(tenantId: string, idempotencyKey?: string): RecomputeClustersOutcome {
    const state = this.getOrCreateTenant(tenantId);
    if (idempotencyKey) {
      const cached = state.recomputeIdempotency.get(idempotencyKey);
      if (cached) {
        return {
          featureId: cached.featureId,
          contractTier: cached.contractTier,
          tenantId: cached.tenantId,
          recomputedCount: cached.recomputedCount,
          clusters: cached.clusters,
          overviewDigest: cached.overviewDigest,
          idempotentReplay: true,
          event: cached.event,
        };
      }
    }

    const nowIso = new Date().toISOString();
    const themeSet = new Set<NormalizedTheme>();
    for (const item of state.responses) {
      for (const theme of item.themes) {
        themeSet.add(theme);
      }
    }

    state.clusters.clear();
    const orderedThemes = Array.from(themeSet).toSorted((a, b) => a.localeCompare(b));
    const clusters = orderedThemes.map((theme) => this.upsertThemeCluster(state, tenantId, theme, nowIso));
    const overviewDigest = buildOverviewDigest(tenantId, clusters);
    const event = createCloudEvent<RecomputeClustersEventData>(
      `tenant/${tenantId}/clusters/recompute`,
      {
        tenantId,
        recomputedCount: clusters.length,
        overviewDigest,
      },
      nowIso
    );

    const outcome: RecomputeClustersOutcome = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      tenantId,
      recomputedCount: clusters.length,
      clusters,
      overviewDigest,
      idempotentReplay: false,
      event,
    };

    if (idempotencyKey) {
      state.recomputeIdempotency.set(idempotencyKey, outcome);
    }
    return outcome;
  }

  setDegradedMode(tenantId: string, enabled: boolean, idempotencyKey?: string): DegradedModeOutcome {
    const state = this.getOrCreateTenant(tenantId);
    if (idempotencyKey) {
      const cached = state.degradedIdempotency.get(idempotencyKey);
      if (cached) {
        return {
          featureId: cached.featureId,
          contractTier: cached.contractTier,
          tenantId: cached.tenantId,
          degradedMode: cached.degradedMode,
          enrichmentMode: cached.enrichmentMode,
          idempotentReplay: true,
          event: cached.event,
        };
      }
    }

    state.degradedMode = enabled;
    const enrichmentMode: EnrichmentMode = enabled ? "lexicon_fallback" : "r38_enriched";
    const nowIso = new Date().toISOString();
    const event = createCloudEvent<DegradedModeEventData>(
      `tenant/${tenantId}/degraded-mode`,
      {
        tenantId,
        degradedMode: enabled,
        enrichmentMode,
      },
      nowIso
    );

    const outcome: DegradedModeOutcome = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      tenantId,
      degradedMode: enabled,
      enrichmentMode,
      idempotentReplay: false,
      event,
    };

    if (idempotencyKey) {
      state.degradedIdempotency.set(idempotencyKey, outcome);
    }
    return outcome;
  }

  getOverview(tenantId: string): ClusterOverview {
    const state = this.getOrCreateTenant(tenantId);
    const clusters = Array.from(state.clusters.values()).toSorted((a, b) => a.theme.localeCompare(b.theme));
    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      tenantId,
      degradedMode: state.degradedMode,
      totalResponses: state.responses.length,
      overallAverageSentiment: computeOverallAverage(state.responses),
      clusters,
      overviewDigest: buildOverviewDigest(tenantId, clusters),
      sla: computeSlaMetrics(state.latencies),
    };
  }

  hasClusterInOtherTenant(tenantId: string, clusterId: string): boolean {
    for (const [otherTenantId, state] of this.tenants.entries()) {
      if (otherTenantId !== tenantId && state.clusters.has(clusterId)) {
        return true;
      }
    }
    return false;
  }

  deleteCluster(tenantId: string, clusterId: string): DeleteClusterOutcome {
    const state = this.getOrCreateTenant(tenantId);
    const deleted = state.clusters.delete(clusterId);
    const nowIso = new Date().toISOString();
    const event = createCloudEvent<DeleteClusterEventData>(
      `tenant/${tenantId}/cluster/${clusterId}`,
      {
        tenantId,
        clusterId,
        deleted,
      },
      nowIso
    );
    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      tenantId,
      clusterId,
      deleted,
      event,
    };
  }

  reset(): void {
    this.tenants.clear();
  }
}

export const defaultRealTimeService = new RealTimeSentimentClusteringService();
