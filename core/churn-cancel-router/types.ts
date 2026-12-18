export const CANCEL_REASONS = [
  "too_expensive",
  "missing_feature",
  "seasonal_pause",
  "switching_competitor",
  "low_usage",
  "other",
] as const;

export type CancelReason = (typeof CANCEL_REASONS)[number];

export const SAVE_OFFER_ACTION_TYPES = [
  "discount_pct",
  "pause_subscription",
  "downgrade_plan",
  "concierge_call",
  "none",
] as const;

export type SaveOfferActionType = (typeof SAVE_OFFER_ACTION_TYPES)[number];

export const SAVE_OFFER_STATUSES = ["offered", "accepted", "declined"] as const;

export type SaveOfferStatus = (typeof SAVE_OFFER_STATUSES)[number];

export const R03_R26_SCHEMA_VERSION = "r03.r26.v1" as const;

export const R03_R26_EVENT_TYPES = [
  "churn.save_offer.routed",
  "churn.save_offer.accepted",
  "churn.save_offer.declined",
] as const;

export type R03R26EventType = (typeof R03_R26_EVENT_TYPES)[number];

export type ChurnCancelRouterErrorCode =
  | "INVALID_INPUT"
  | "OFFER_NOT_FOUND"
  | "FORBIDDEN_CROSS_TENANT"
  | "INVALID_OFFER_TRANSITION"
  | "ABUSE_GUARD_BLOCKED";

export interface R20BillingAction {
  readonly actionType: SaveOfferActionType;
  readonly isMonetaryOrPause: boolean;
  readonly discountPct?: number;
  readonly durationMonths?: number;
  readonly pauseDays?: number;
  readonly targetPlanTier?: string;
  readonly conciergeQueue?: string;
  readonly idempotencyKey: string;
}

export interface SaveOffer {
  readonly actionType: SaveOfferActionType;
  readonly headline: string;
  readonly description: string;
  readonly billingAction: R20BillingAction;
}

export interface AbuseGuardDetails {
  readonly reason: "r20_annual_offer_limit_reached";
  readonly windowDays: number;
  readonly priorAcceptedOfferId: string;
  readonly priorAcceptedAt: string;
  readonly eligibleAgainAt: string;
  readonly blockedActionType: SaveOfferActionType;
  readonly fallbackActionType: SaveOfferActionType;
}

export interface R03R26EventPayload {
  readonly eventId: string;
  readonly schemaVersion: typeof R03_R26_SCHEMA_VERSION;
  readonly eventType: R03R26EventType;
  readonly occurredAt: string;
  readonly tenantId: string;
  readonly accountId: string;
  readonly subscriptionId: string;
  readonly offerId: string;
  readonly cancelReason: CancelReason;
  readonly r38ReasonTag: string;
  readonly r20ActionType: SaveOfferActionType;
  readonly abuseGuardTriggered: boolean;
  readonly proceedToCancel: boolean;
  readonly payloadHash: string;
}

export interface SaveOfferLedgerEntry {
  readonly offerId: string;
  readonly tenantId: string;
  readonly accountId: string;
  readonly subscriptionId: string;
  readonly cancelReason: CancelReason;
  readonly r38ReasonTag: string;
  readonly verbatimFeedback?: string;
  readonly routedOffer: SaveOffer;
  readonly status: SaveOfferStatus;
  readonly abuseGuardTriggered: boolean;
  readonly abuseGuardDetails?: AbuseGuardDetails;
  readonly createdAt: string;
  readonly decidedAt?: string;
  readonly decisionActor?: string;
  readonly decisionNote?: string;
  readonly auditHash: string;
  readonly events: readonly R03R26EventPayload[];
}

export interface RouteSaveOfferInput {
  readonly tenantId: string;
  readonly accountId: string;
  readonly subscriptionId: string;
  readonly cancelReason: CancelReason;
  readonly r38ReasonTag?: string;
  readonly verbatimFeedback?: string;
  readonly currentMonthlyMrrCents?: number;
  readonly occurredAt?: string;
}

export interface AcceptOfferInput {
  readonly tenantId: string;
  readonly offerId: string;
  readonly decisionActor?: string;
  readonly decisionNote?: string;
  readonly decidedAt?: string;
}

export interface DeclineOfferInput {
  readonly tenantId: string;
  readonly offerId: string;
  readonly decisionActor?: string;
  readonly decisionNote?: string;
  readonly decidedAt?: string;
}

export interface RouteSaveOfferResult {
  readonly entry: SaveOfferLedgerEntry;
  readonly event: R03R26EventPayload;
}

export interface OfferDecisionResult {
  readonly entry: SaveOfferLedgerEntry;
  readonly event: R03R26EventPayload;
}

export interface ListLedgerFilters {
  readonly accountId?: string;
  readonly status?: SaveOfferStatus;
}

export interface ReasonConversionMetrics {
  readonly offered: number;
  readonly accepted: number;
  readonly declined: number;
  readonly pending: number;
  readonly saveConversionRate: number;
}

export interface SaveOfferConversionMetrics {
  readonly tenantId: string;
  readonly totalSessions: number;
  readonly totalActionableOffers: number;
  readonly totalAccepted: number;
  readonly totalDeclined: number;
  readonly totalPending: number;
  readonly abuseGuardBlockedCount: number;
  readonly saveConversionRate: number;
  readonly overallSaveRate: number;
  readonly byReason: Readonly<Record<CancelReason, ReasonConversionMetrics>>;
  readonly byActionType: Readonly<Record<SaveOfferActionType, number>>;
}
