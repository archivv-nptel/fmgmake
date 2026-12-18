export const MAX_TASKS_PER_RESPONDENT = 8 as const;
export const MIN_ITEMS_PER_TASK = 3 as const;
export const MAX_ITEMS_PER_TASK = 5 as const;

export type ActorRole = "owner" | "admin" | "analyst" | "viewer";

export interface ActorContext {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly ActorRole[];
}

export type StudyMode = "maxdiff" | "conjoint" | "hybrid";

export interface ResearchItem {
  readonly id: string;
  readonly label: string;
  readonly attribute?: string;
  readonly priceDelta?: number;
}

export interface PricePoint {
  readonly price: number;
  readonly label: string;
}

export interface CreateStudyInput {
  readonly name: string;
  readonly mode: StudyMode;
  readonly currency?: string;
  readonly items: readonly ResearchItem[];
  readonly itemsPerTask?: number;
  readonly requestedTasksPerRespondent?: number;
  readonly pricePoints?: readonly PricePoint[];
  readonly basePrice?: number;
}

export interface BibdTask {
  readonly taskIndex: number;
  readonly itemIds: readonly string[];
}

export interface BibdDesign {
  readonly tasksPerRespondent: number;
  readonly fatigueCapApplied: boolean;
  readonly requestedTasks: number;
  readonly itemsPerTask: number;
  readonly tasks: readonly BibdTask[];
  readonly itemAppearances: Readonly<Record<string, number>>;
  readonly balanceRatio: number;
}

export interface StudyRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly createdBy: string;
  readonly name: string;
  readonly mode: StudyMode;
  readonly currency: string;
  readonly items: readonly ResearchItem[];
  readonly pricePoints: readonly PricePoint[];
  readonly basePrice: number;
  readonly design: BibdDesign;
  readonly createdAt: string;
}

export interface TaskChoice {
  readonly taskIndex: number;
  readonly bestItemId: string;
  readonly worstItemId: string;
  readonly selectedPrice?: number;
}

export interface SubmitResponseInput {
  readonly studyId: string;
  readonly respondentKey: string;
  readonly choices: readonly TaskChoice[];
}

export interface RespondentSubmission {
  readonly id: string;
  readonly studyId: string;
  readonly tenantId: string;
  readonly respondentKey: string;
  readonly choices: readonly TaskChoice[];
  readonly submittedAt: string;
}

export interface ItemUtilityResult {
  readonly itemId: string;
  readonly label: string;
  readonly attribute: string;
  readonly shownCount: number;
  readonly bestCount: number;
  readonly worstCount: number;
  readonly bestWorstScore: number;
  readonly rawUtility: number;
  readonly zeroCenteredUtility: number;
  readonly preferenceSharePct: number;
  readonly posteriorStdDev: number;
}

export interface WillingnessToPayEntry {
  readonly itemId: string;
  readonly label: string;
  readonly utilityGainOverMean: number;
  readonly wtpDelta: number;
  readonly impliedPrice: number;
}

export interface PriceElasticityPoint {
  readonly price: number;
  readonly label: string;
  readonly predictedSharePct: number;
  readonly elasticity: number;
}

export interface ConjointPricingTradeoff {
  readonly currency: string;
  readonly basePrice: number;
  readonly priceUtilitySlope: number;
  readonly averageElasticity: number;
  readonly optimalPricePoint: number;
  readonly wtpByItem: readonly WillingnessToPayEntry[];
  readonly elasticityCurve: readonly PriceElasticityPoint[];
}

export interface UtilityAnalysisResult {
  readonly studyId: string;
  readonly tenantId: string;
  readonly respondentCount: number;
  readonly totalChoices: number;
  readonly convergenceIterations: number;
  readonly items: readonly ItemUtilityResult[];
  readonly pricingTradeoff: ConjointPricingTradeoff;
}

export interface R37FatigueCompliance {
  readonly maxTasksCap: number;
  readonly actualTasksPerRespondent: number;
  readonly fatigueCapApplied: boolean;
  readonly balanceRatio: number;
}

export interface R37SummaryMetrics {
  readonly respondentCount: number;
  readonly totalChoices: number;
  readonly topItemId: string | null;
  readonly topPreferenceSharePct: number;
  readonly preferenceShareSumPct: number;
  readonly averagePriceElasticity: number;
  readonly optimalPricePoint: number;
}

export interface R37AnalyticsExportPayload {
  readonly schemaVersion: "r37.v1";
  readonly featureCode: "R22-F50";
  readonly exportId: string;
  readonly studyId: string;
  readonly tenantId: string;
  readonly studyName: string;
  readonly mode: StudyMode;
  readonly fatigueCompliance: R37FatigueCompliance;
  readonly summary: R37SummaryMetrics;
  readonly utilities: readonly ItemUtilityResult[];
  readonly pricingTradeoff: ConjointPricingTradeoff;
  readonly exportedAt: string;
}

export interface DeleteStudyResult {
  readonly deleted: true;
  readonly studyId: string;
}
