export const PMF_DISAPPOINTMENT_CHOICES = [
  "very_disappointed",
  "somewhat_disappointed",
  "not_disappointed",
  "no_longer_use",
] as const;

export type PmfDisappointmentChoice = (typeof PMF_DISAPPOINTMENT_CHOICES)[number];

export const PMF_STATUS_VALUES = ["achieved", "approaching", "pre_pmf"] as const;

export type PmfStatus = (typeof PMF_STATUS_VALUES)[number];

export const SEAN_ELLIS_QUESTION = "How would you feel if you could no longer use this product?" as const;

export const PMF_BENCHMARK_PCT = 40 as const;

export const PMF_APPROACHING_MIN_PCT = 25 as const;

export interface PmfCampaign {
  id: string;
  tenantId: string;
  name: string;
  question: string;
  samplingRate: number;
  minAccountAgeDays: number;
  minSessions: number;
  cooldownDays: number;
  createdAt: string;
}

export interface CreateCampaignInput {
  tenantId: string;
  name: string;
  question?: string;
  samplingRate?: number;
  minAccountAgeDays?: number;
  minSessions?: number;
  cooldownDays?: number;
  nowIso?: string;
}

export interface PmfResponse {
  id: string;
  tenantId: string;
  campaignId: string;
  userId: string;
  choice: PmfDisappointmentChoice;
  cohort: string;
  period: string;
  segment: string;
  primaryBenefit?: string;
  idealUserDescription?: string;
  improvementSuggestion?: string;
  submittedAt: string;
}

export interface RecordResponseInput {
  tenantId: string;
  campaignId: string;
  userId: string;
  choice: PmfDisappointmentChoice;
  cohort?: string;
  period?: string;
  segment?: string;
  primaryBenefit?: string;
  idealUserDescription?: string;
  improvementSuggestion?: string;
  submittedAt?: string;
}

export type SamplingReason =
  | "selected"
  | "not_in_sample"
  | "account_too_new"
  | "insufficient_sessions"
  | "in_cooldown"
  | "already_responded";

export interface EvaluateSamplingInput {
  tenantId: string;
  campaignId: string;
  userId: string;
  accountAgeDays?: number;
  sessionCount?: number;
  lastSurveyedAt?: string;
  nowIso?: string;
}

export interface SamplingDecision {
  campaignId: string;
  userId: string;
  eligible: boolean;
  selected: boolean;
  reason: SamplingReason;
  hashHex: string;
  bucketPct: number;
  samplingRatePct: number;
}

export interface PmfChoiceCounts {
  very_disappointed: number;
  somewhat_disappointed: number;
  not_disappointed: number;
  no_longer_use: number;
}

export interface PmfScoreSummary {
  counts: PmfChoiceCounts;
  totalResponses: number;
  eligibleResponses: number;
  pmfScorePct: number;
  rawPmfScorePct: number;
  benchmarkPct: number;
  meetsBenchmark: boolean;
  gapToBenchmarkPct: number;
  status: PmfStatus;
}

export interface CohortBreakdownEntry extends PmfScoreSummary {
  cohort: string;
}

export interface PeriodBreakdownEntry extends PmfScoreSummary {
  period: string;
}

export interface HxcSegmentSummaryItem {
  segment: string;
  hxcCount: number;
  shareOfHxcPct: number;
  segmentEligibleResponses: number;
  segmentPmfScorePct: number;
}

export interface HxcCountItem {
  label: string;
  count: number;
}

export interface HxcSummary {
  hxcCount: number;
  hxcShareOfActivePct: number;
  hxcShareOfTotalPct: number;
  topSegments: HxcSegmentSummaryItem[];
  topBenefits: HxcCountItem[];
  topIdealUserProfiles: HxcCountItem[];
  persuadableImprovements: HxcCountItem[];
}

export interface GetCohortReportInput {
  tenantId: string;
  campaignId: string;
  cohort?: string;
  period?: string;
  segment?: string;
}

export interface PmfCohortReport {
  campaign: PmfCampaign;
  filters: {
    cohort?: string;
    period?: string;
    segment?: string;
  };
  overall: PmfScoreSummary;
  byCohort: CohortBreakdownEntry[];
  byPeriod: PeriodBreakdownEntry[];
  hxcSummary: HxcSummary;
}

export interface PmfTrackerStore {
  createCampaign(input: CreateCampaignInput): PmfCampaign;
  recordResponse(input: RecordResponseInput): PmfResponse;
  evaluateSamplingEligibility(input: EvaluateSamplingInput): SamplingDecision;
  getCohortReport(input: GetCohortReportInput): PmfCohortReport;
  listCampaigns(tenantId: string): PmfCampaign[];
  reset(): void;
}
