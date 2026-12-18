export type ModelRole = "embedding" | "llm" | "time-series" | "tabular-churn" | "guardrail" | "reranker";

export type ModelComplianceStatus = "approved" | "quarantined";

export type DeploymentTier = "budget" | "balanced" | "enterprise";

export type ChurnRiskTier = "low" | "medium" | "high" | "critical";

export type R26CrmRoute =
  | "retention-desk-urgent"
  | "csm-proactive-outreach"
  | "nurture-monitor"
  | "advocacy-track";

export interface OpenWeightModelEntry {
  readonly id: string;
  readonly name: string;
  readonly role: ModelRole;
  readonly license: string;
  readonly status: ModelComplianceStatus;
  readonly commercialSafe: boolean;
  readonly vramGb: number;
  readonly reason: string;
  readonly recommendedAlternative?: string;
}

export interface LicenseValidationInput {
  readonly modelName: string;
  readonly licenseOverride?: string;
}

export type LicenseComplianceCode = "COMMERCIAL_SAFE" | "NON_COMMERCIAL_QUARANTINED" | "UNREGISTERED_MODEL";

export interface LicenseValidationResult {
  readonly modelName: string;
  readonly allowed: boolean;
  readonly status: "approved" | "quarantined" | "unregistered";
  readonly license: string;
  readonly complianceCode: LicenseComplianceCode;
  readonly message: string;
  readonly recommendedAlternative?: string;
}

export interface DeploymentComboSpec {
  readonly tier: DeploymentTier;
  readonly gpuHardware: string;
  readonly embeddingModel: string;
  readonly probeLlmModel: string;
  readonly forecastModel: string;
  readonly churnModel: string;
  readonly guardrailModel: string;
  readonly costPer100kResponsesUsd: number;
  readonly defaultRevenuePer100kUsd: number;
  readonly maxLatencyMs: number;
}

export interface UnitEconomicsInput {
  readonly tier: DeploymentTier;
  readonly responseCount: number;
  readonly revenuePer100kUsd?: number;
}

export interface UnitEconomicsResult {
  readonly tier: DeploymentTier;
  readonly gpuHardware: string;
  readonly responseCount: number;
  readonly costPer100kResponsesUsd: number;
  readonly totalInfraCostUsd: number;
  readonly revenuePer100kUsd: number;
  readonly totalRevenueUsd: number;
  readonly grossMarginPercent: number;
  readonly meetsCostTargetBand: boolean;
  readonly meetsGrossMarginTarget: boolean;
  readonly models: {
    readonly embedding: string;
    readonly probeLlm: string;
    readonly forecast: string;
    readonly churn: string;
    readonly guardrail: string;
  };
}

export interface VocFeedbackInput {
  readonly responseId?: string;
  readonly customerId: string;
  readonly text: string;
  readonly rating?: number;
}

export interface VocThemeCluster {
  readonly clusterId: string;
  readonly label: string;
  readonly topKeywords: readonly string[];
  readonly responseIds: readonly string[];
  readonly responseCount: number;
  readonly averageRating: number | null;
}

export interface AdaptiveProbe {
  readonly probeId: string;
  readonly clusterId: string;
  readonly targetTheme: string;
  readonly promptText: string;
  readonly generatedByModel: string;
  readonly guardrailModel: string;
  readonly guardrailPassed: boolean;
}

export interface ChurnSignalScore {
  readonly signalId: string;
  readonly responseId: string;
  readonly customerId: string;
  readonly riskScore: number;
  readonly riskTier: ChurnRiskTier;
  readonly matchedSignals: readonly string[];
  readonly r26CrmRoute: R26CrmRoute;
  readonly scoredByModel: string;
}

export interface VocPipelineRunInput {
  readonly tenantId: string;
  readonly tier: DeploymentTier;
  readonly responses: readonly VocFeedbackInput[];
  readonly requestedModels?: readonly string[];
  readonly jaccardThreshold?: number;
  readonly revenuePer100kUsd?: number;
}

export interface VocPipelineRunResult {
  readonly runId: string;
  readonly tenantId: string;
  readonly tier: DeploymentTier;
  readonly createdAt: string;
  readonly clusters: readonly VocThemeCluster[];
  readonly probes: readonly AdaptiveProbe[];
  readonly churnSignals: readonly ChurnSignalScore[];
  readonly economics: UnitEconomicsResult;
  readonly highRiskCount: number;
}

export interface ModelRegistrySnapshot {
  readonly approved: readonly OpenWeightModelEntry[];
  readonly quarantined: readonly OpenWeightModelEntry[];
  readonly combos: readonly DeploymentComboSpec[];
}
