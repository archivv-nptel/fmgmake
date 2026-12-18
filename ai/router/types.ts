import { z } from "zod";

export const FEATURE_ID = "R22-F10" as const;
export const CONTRACT_TIER = "OWN-04" as const;
export const CONTRACT_ID = "contracts.ai.router.openai.v1" as const;
export const STORAGE_MODEL = "fmgmake_ai_routing_traces_f10" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.r38_unified_ai_router_dlp_guardrails.v1" as const;

export type ModelRouteId = "local_fast" | "balanced_cloud" | "frontier_reasoning";
export type EgressMode = "zero_egress_local" | "cloud";

export const DlpCategorySchema = z.enum(["api_key", "email", "ssn", "credit_card"]);
export type DlpCategory = z.infer<typeof DlpCategorySchema>;

export const DlpActionSchema = z.enum(["redact", "block", "allow"]);
export type DlpAction = z.infer<typeof DlpActionSchema>;

export const RoutingPrioritySchema = z.enum(["cost", "latency", "quality", "balanced"]);
export type RoutingPriority = z.infer<typeof RoutingPrioritySchema>;

export const ParetoWeightsSchema = z.object({
  costWeight: z.number().min(0).max(1),
  latencyWeight: z.number().min(0).max(1),
  qualityWeight: z.number().min(0).max(1),
});
export type ParetoWeights = z.infer<typeof ParetoWeightsSchema>;

export interface ModelProfile {
  readonly id: ModelRouteId;
  readonly provider: string;
  readonly modelName: string;
  readonly costPer1kTokensUsd: number;
  readonly latencyMsP50: number;
  readonly qualityScore: number;
  readonly egressMode: EgressMode;
}

export interface TenantRouterPolicy {
  readonly tenantId: string;
  readonly tokenBudgetCeiling: number;
  readonly dlpAction: DlpAction;
  readonly enabledDlpCategories: readonly DlpCategory[];
  readonly paretoWeights: ParetoWeights;
  readonly degradedMode: boolean;
  readonly updatedAt: string;
}

export interface DlpFinding {
  readonly category: DlpCategory;
  readonly count: number;
  readonly redactionToken: string;
}

export interface DlpScanResult {
  readonly sanitizedPrompt: string;
  readonly findings: readonly DlpFinding[];
  readonly totalFindings: number;
  readonly blocked: boolean;
}

export interface ParetoCandidateScore {
  readonly routeId: ModelRouteId;
  readonly score: number;
  readonly costPer1kTokensUsd: number;
  readonly latencyMsP50: number;
  readonly qualityScore: number;
}

export interface CloudEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractId: typeof CONTRACT_ID;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly traceId: string;
  readonly routeId: ModelRouteId;
  readonly traceDigest: string;
  readonly dlpFindingsCount: number;
  readonly blocked: boolean;
  readonly degradedMode: boolean;
  readonly estimatedTokens: number;
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly source: string;
  readonly id: string;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: CloudEventData;
}

export interface RoutingTraceRecord {
  readonly traceId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly featureId: typeof FEATURE_ID;
  readonly contractId: typeof CONTRACT_ID;
  readonly selectedRoute: ModelRouteId;
  readonly modelName: string;
  readonly egressMode: EgressMode;
  readonly degradedMode: boolean;
  readonly sanitizedPrompt: string;
  readonly estimatedTokens: number;
  readonly estimatedCostUsd: number;
  readonly dlpFindings: readonly DlpFinding[];
  readonly dlpBlocked: boolean;
  readonly paretoRanking: readonly ParetoCandidateScore[];
  readonly traceDigest: string;
  readonly cloudEvent: CloudEventEnvelope;
  readonly createdAt: string;
}

export interface RouterMetrics {
  readonly totalTraces: number;
  readonly totalDlpBlocked: number;
  readonly totalDlpRedacted: number;
  readonly totalDlpFindings: number;
  readonly tokensUsed: number;
  readonly tokenBudgetCeiling: number;
  readonly remainingTokenBudget: number;
  readonly degradedRoutesCount: number;
}

export interface TenantRouterSummary {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractId: typeof CONTRACT_ID;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly policy: TenantRouterPolicy;
  readonly traces: readonly RoutingTraceRecord[];
  readonly metrics: RouterMetrics;
}

export const RoutePromptInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  prompt: z.string().min(1).max(32_000),
  estimatedTokens: z.number().int().min(1).max(1_000_000).optional(),
  priority: RoutingPrioritySchema.optional(),
  preferredWeights: ParetoWeightsSchema.optional(),
});
export type RoutePromptInput = z.infer<typeof RoutePromptInputSchema>;

export const UpdatePolicyInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  tokenBudgetCeiling: z.number().int().min(100).max(100_000_000).optional(),
  dlpAction: DlpActionSchema.optional(),
  enabledDlpCategories: z.array(DlpCategorySchema).min(1).optional(),
  paretoWeights: ParetoWeightsSchema.optional(),
});
export type UpdatePolicyInput = z.infer<typeof UpdatePolicyInputSchema>;

export const SetDegradedModeInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  enabled: z.boolean(),
  reason: z.string().min(1).max(256).optional(),
});
export type SetDegradedModeInput = z.infer<typeof SetDegradedModeInputSchema>;

export const RouterPostActionSchema = z.discriminatedUnion("action", [
  RoutePromptInputSchema.extend({ action: z.literal("route_prompt") }),
  UpdatePolicyInputSchema.extend({ action: z.literal("update_policy") }),
  SetDegradedModeInputSchema.extend({ action: z.literal("set_degraded_mode") }),
]);
export type RouterPostAction = z.infer<typeof RouterPostActionSchema>;
