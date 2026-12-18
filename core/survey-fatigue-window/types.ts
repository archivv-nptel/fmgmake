export const SEND_ELIGIBILITY_DECISIONS = [
  "eligible",
  "blocked_opt_out",
  "blocked_cooldown",
  "blocked_fatigue_threshold",
] as const;

export type SendEligibilityDecision = (typeof SEND_ELIGIBILITY_DECISIONS)[number];

export const SCORING_MODES = ["lightgbm_r07", "cold_start_fallback"] as const;

export type ScoringMode = (typeof SCORING_MODES)[number];

export const FATIGUE_POLICY_DEFAULTS = {
  coldStartMinActivities: 3,
  coldStartCooldownDays: 7,
  defaultWarmCooldownDays: 3,
  defaultMaxFatigueScore: 75,
  lookbackWindowDays: 30,
  windowSpanHours: 2,
} as const;

export interface ActivityEvent {
  readonly eventId: string;
  readonly tenantId: string;
  readonly respondentId: string;
  readonly occurredAt: string;
  readonly localHour: number;
  readonly channel: string;
  readonly engagementWeight: number;
}

export interface SurveyDeliveryRecord {
  readonly deliveryId: string;
  readonly tenantId: string;
  readonly respondentId: string;
  readonly surveyId: string;
  readonly sentAt: string;
  readonly completed: boolean;
  readonly respondedAt: string | null;
  readonly localHour: number | null;
}

export interface RecordActivityInput {
  readonly tenantId: string;
  readonly respondentId: string;
  readonly occurredAt: string;
  readonly localHour: number;
  readonly channel?: string;
  readonly engagementWeight?: number;
}

export interface RecordSurveySentInput {
  readonly tenantId: string;
  readonly respondentId: string;
  readonly surveyId: string;
  readonly sentAt: string;
  readonly completed?: boolean;
  readonly respondedAt?: string;
  readonly localHour?: number;
}

export interface SetOptOutInput {
  readonly tenantId: string;
  readonly respondentId: string;
  readonly optedOut: boolean;
  readonly updatedAt?: string;
  readonly reason?: string;
}

export interface EvaluateSendWindowInput {
  readonly tenantId: string;
  readonly respondentId: string;
  readonly now?: string;
  readonly timezoneOffsetMinutes?: number;
  readonly preferredHours?: readonly number[];
  readonly cooldownDays?: number;
  readonly maxFatigueScore?: number;
}

export interface CandidateHourScore {
  readonly hour: number;
  readonly score: number;
  readonly activitySignal: number;
  readonly completionSignal: number;
  readonly fatiguePenalty: number;
  readonly predictedResponseLiftPct: number;
}

export interface OptimalSendWindow {
  readonly startHour: number;
  readonly endHour: number;
  readonly bestHour: number;
  readonly score: number;
  readonly predictedResponseLiftPct: number;
  readonly timezoneOffsetMinutes: number;
}

export interface SendWindowEvaluation {
  readonly evaluationHash: string;
  readonly tenantId: string;
  readonly respondentId: string;
  readonly eligible: boolean;
  readonly decision: SendEligibilityDecision;
  readonly scoringMode: ScoringMode;
  readonly fatigueScore: number;
  readonly cooldownDaysApplied: number;
  readonly optedOut: boolean;
  readonly optimalWindow: OptimalSendWindow | null;
  readonly candidateScores: readonly CandidateHourScore[];
  readonly nextEligibleAt: string | null;
  readonly evaluatedAt: string;
  readonly reason: string;
}

export interface RespondentFatigueProfile {
  readonly tenantId: string;
  readonly respondentId: string;
  readonly profileHash: string;
  readonly optedOut: boolean;
  readonly optOutReason: string | null;
  readonly optOutUpdatedAt: string | null;
  readonly activityCount: number;
  readonly isColdStart: boolean;
  readonly surveysSent30d: number;
  readonly surveysCompleted30d: number;
  readonly completionRate: number;
  readonly fatigueScore: number;
  readonly lastSurveySentAt: string | null;
  readonly nextEligibleAt: string | null;
  readonly topActiveHours: readonly number[];
}
