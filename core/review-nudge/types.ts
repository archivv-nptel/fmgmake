export type ReviewPlatform = "g2" | "trustpilot" | "app_store" | "play_store";

export type NpsSegment = "promoter" | "passive" | "detractor";

export type ReviewBranchAction =
  | "nudge_deep_link"
  | "neutral_review_option"
  | "feedback_with_open_review_access";

export type ComplianceSeverity = "error" | "warning";

export type ComplianceRuleCode =
  | "FTC_STAR_SOLICITATION"
  | "FTC_CONDITIONAL_GATING"
  | "FTC_CONDITIONAL_INCENTIVE"
  | "FTC_NEGATIVE_SUPPRESSION"
  | "FTC_REVIEW_GATING_BLOCKED";

export interface ComplianceViolation {
  readonly ruleCode: ComplianceRuleCode;
  readonly severity: ComplianceSeverity;
  readonly matchedPhrase: string;
  readonly reason: string;
  readonly remediation: string;
}

export interface ComplianceLintResult {
  readonly compliant: boolean;
  readonly violations: readonly ComplianceViolation[];
  readonly suggestedNeutralCopy: string;
}

export interface PlatformTarget {
  readonly platform: ReviewPlatform;
  readonly destinationId: string;
  readonly priority: number;
  readonly enabled: boolean;
}

export interface ReviewNudgeConfig {
  readonly id: string;
  readonly tenantId: string;
  readonly surveyId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly promptCopy: string;
  readonly neutralFallbackCopy: string;
  readonly platforms: readonly PlatformTarget[];
  readonly cooldownDays: number;
  readonly incentiveOffered: boolean;
  readonly incentiveConditionedOnPositiveRating: boolean;
  readonly blockNonPromoters: boolean;
  readonly createdAt: string;
}

export interface CreateReviewNudgeConfigInput {
  readonly tenantId: string;
  readonly surveyId: string;
  readonly name: string;
  readonly enabled?: boolean;
  readonly promptCopy: string;
  readonly neutralFallbackCopy?: string;
  readonly platforms: readonly PlatformTarget[];
  readonly cooldownDays?: number;
  readonly incentiveOffered?: boolean;
  readonly incentiveConditionedOnPositiveRating?: boolean;
  readonly blockNonPromoters?: boolean;
}

export interface ReviewDeepLink {
  readonly platform: ReviewPlatform;
  readonly url: string;
  readonly priority: number;
}

export interface EvaluateSurveyInput {
  readonly tenantId: string;
  readonly configId: string;
  readonly respondentId: string;
  readonly npsScore: number;
  readonly preferredPlatform?: ReviewPlatform;
  readonly evaluatedAt?: string;
}

export type R03EventType =
  | "review_nudge.evaluated"
  | "review_nudge.deep_link_clicked"
  | "review_nudge.review_submitted"
  | "review_nudge.compliance_blocked";

export interface R03WebhookPayload {
  readonly configId: string;
  readonly surveyId: string;
  readonly respondentHash: string;
  readonly npsScore: number | null;
  readonly segment: NpsSegment | null;
  readonly branchAction: ReviewBranchAction | null;
  readonly platform: ReviewPlatform | null;
  readonly deepLinkUrl: string | null;
  readonly ftcNonGatedVerified: boolean;
  readonly suppressedByCooldown: boolean;
}

export interface R03WebhookEvent {
  readonly schemaVersion: "r03.v1";
  readonly eventId: string;
  readonly eventType: R03EventType;
  readonly tenantId: string;
  readonly occurredAt: string;
  readonly signature: string;
  readonly payload: R03WebhookPayload;
}

export type R26FunnelStage = "nudge_shown" | "deep_link_clicked" | "review_submitted";

export interface R26TrackingMetadata {
  readonly trackingSchema: "r26.v1";
  readonly trackingId: string;
  readonly tenantId: string;
  readonly configId: string;
  readonly platform: ReviewPlatform;
  readonly segment: NpsSegment;
  readonly funnelStage: R26FunnelStage;
  readonly recordedAt: string;
  readonly attributionHash: string;
}

export interface PlatformVelocityBreakdown {
  readonly platform: ReviewPlatform;
  readonly nudgesShown: number;
  readonly deepLinkClicks: number;
  readonly reviewsSubmitted: number;
  readonly clickThroughRate: number;
  readonly conversionRate: number;
}

export interface R26VelocityMetrics {
  readonly trackingSchema: "r26.v1";
  readonly tenantId: string;
  readonly configId: string | null;
  readonly windowDays: number;
  readonly totalEvaluations: number;
  readonly promoterEvaluations: number;
  readonly nonPromoterEvaluations: number;
  readonly nudgesShown: number;
  readonly deepLinkClicks: number;
  readonly reviewsSubmitted: number;
  readonly clickThroughRate: number;
  readonly conversionRate: number;
  readonly reviewVelocityPerDay: number;
  readonly byPlatform: readonly PlatformVelocityBreakdown[];
}

export interface EvaluateSurveyResult {
  readonly tenantId: string;
  readonly configId: string;
  readonly surveyId: string;
  readonly npsScore: number;
  readonly segment: NpsSegment;
  readonly branchAction: ReviewBranchAction;
  readonly copyToDisplay: string;
  readonly primaryDeepLink: ReviewDeepLink | null;
  readonly availableReviewLinks: readonly ReviewDeepLink[];
  readonly nonPromoterAccessPreserved: boolean;
  readonly suppressedByCooldown: boolean;
  readonly r03WebhookEvent: R03WebhookEvent;
  readonly r26Tracking: R26TrackingMetadata | null;
}

export interface RecordConversionInput {
  readonly tenantId: string;
  readonly configId: string;
  readonly respondentId: string;
  readonly platform: ReviewPlatform;
  readonly segment: NpsSegment;
  readonly stage: "deep_link_clicked" | "review_submitted";
  readonly recordedAt?: string;
}

export interface RecordConversionResult {
  readonly r03WebhookEvent: R03WebhookEvent;
  readonly r26Tracking: R26TrackingMetadata;
  readonly metrics: R26VelocityMetrics;
}

export type ReviewNudgeErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "COMPLIANCE_VIOLATION";

export class ReviewNudgeError extends Error {
  readonly statusCode: number;
  readonly code: ReviewNudgeErrorCode;
  readonly violations: readonly ComplianceViolation[];

  constructor(
    message: string,
    statusCode: number,
    code: ReviewNudgeErrorCode,
    violations: readonly ComplianceViolation[] = []
  ) {
    super(message);
    this.name = "ReviewNudgeError";
    this.statusCode = statusCode;
    this.code = code;
    this.violations = violations;
  }
}
