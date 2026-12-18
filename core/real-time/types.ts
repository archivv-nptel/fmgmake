export const FEATURE_ID = "R22-F04" as const;
export const CONTRACT_TIER = "OWN-19" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.real_time_sentiment_theme_clustering.v1" as const;
export const P95_SLA_TARGET_MS = 950 as const;

export type SentimentPolarity = "positive" | "neutral" | "negative";

export type NormalizedTheme = "pricing" | "performance" | "support" | "onboarding" | "ux" | "general";

export type EnrichmentMode = "r38_enriched" | "lexicon_fallback";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface AnalyzeResponseInput {
  readonly tenantId: string;
  readonly responseId: string;
  readonly surveyId: string;
  readonly text: string;
  readonly idempotencyKey?: string;
  readonly observedLatencyMs?: number;
}

export interface SentimentResult {
  readonly responseId: string;
  readonly surveyId: string;
  readonly tenantId: string;
  readonly score: number;
  readonly polarity: SentimentPolarity;
  readonly themes: readonly NormalizedTheme[];
  readonly enrichmentMode: EnrichmentMode;
  readonly degradedMode: boolean;
  readonly latencyMs: number;
  readonly analyzedAt: string;
}

export interface ThemeCluster {
  readonly clusterId: string;
  readonly tenantId: string;
  readonly theme: NormalizedTheme;
  readonly volume: number;
  readonly averageSentiment: number;
  readonly polarity: SentimentPolarity;
  readonly positiveCount: number;
  readonly neutralCount: number;
  readonly negativeCount: number;
  readonly sampleResponseIds: readonly string[];
  readonly digest: string;
  readonly updatedAt: string;
}

export interface SlaMetrics {
  readonly sampleCount: number;
  readonly p95LatencyMs: number;
  readonly slaTargetMs: number;
  readonly slaCompliant: boolean;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly data: TData;
}

export interface AnalyzeResponseEventData {
  readonly responseId: string;
  readonly themes: readonly NormalizedTheme[];
  readonly polarity: SentimentPolarity;
  readonly degradedMode: boolean;
}

export interface AnalyzeResponseOutcome {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly result: SentimentResult;
  readonly updatedClusters: readonly ThemeCluster[];
  readonly sla: SlaMetrics;
  readonly idempotentReplay: boolean;
  readonly event: CloudEventEnvelope<AnalyzeResponseEventData>;
}

export interface ClusterOverview {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly totalResponses: number;
  readonly overallAverageSentiment: number;
  readonly clusters: readonly ThemeCluster[];
  readonly overviewDigest: string;
  readonly sla: SlaMetrics;
}

export interface RecomputeClustersEventData {
  readonly tenantId: string;
  readonly recomputedCount: number;
  readonly overviewDigest: string;
}

export interface RecomputeClustersOutcome {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly tenantId: string;
  readonly recomputedCount: number;
  readonly clusters: readonly ThemeCluster[];
  readonly overviewDigest: string;
  readonly idempotentReplay: boolean;
  readonly event: CloudEventEnvelope<RecomputeClustersEventData>;
}

export interface DegradedModeEventData {
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly enrichmentMode: EnrichmentMode;
}

export interface DegradedModeOutcome {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly enrichmentMode: EnrichmentMode;
  readonly idempotentReplay: boolean;
  readonly event: CloudEventEnvelope<DegradedModeEventData>;
}

export interface DeleteClusterEventData {
  readonly tenantId: string;
  readonly clusterId: string;
  readonly deleted: boolean;
}

export interface DeleteClusterOutcome {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly tenantId: string;
  readonly clusterId: string;
  readonly deleted: boolean;
  readonly event: CloudEventEnvelope<DeleteClusterEventData>;
}
