export type OverflowMode = "waitlist" | "redirect";

export type QuotaScope = "global" | "segment";

export type QuotaReservationStatus = "reserved" | "waitlisted" | "redirected" | "released";

export type WaitlistEntryStatus = "waiting" | "promoted" | "canceled";

export type QuotaErrorCode = "UNAUTHORIZED" | "FORBIDDEN_TENANT" | "NOT_FOUND" | "INVALID_INPUT" | "CONFLICT";

export interface SegmentQuotaConfig {
  readonly segmentKey: string;
  readonly limit: number;
  readonly fallbackRedirectUrl?: string;
}

export interface SegmentQuotaState {
  readonly segmentKey: string;
  readonly limit: number;
  readonly remaining: number;
  readonly reservedCount: number;
  readonly fallbackRedirectUrl: string | null;
}

export interface CreateCampaignQuotaInput {
  readonly campaignId: string;
  readonly globalLimit: number;
  readonly overflowMode: OverflowMode;
  readonly fallbackRedirectUrl?: string;
  readonly autoPromoteWaitlist?: boolean;
  readonly segments?: readonly SegmentQuotaConfig[];
}

export interface CampaignQuotaSnapshot {
  readonly campaignId: string;
  readonly tenantId: string;
  readonly globalLimit: number;
  readonly globalRemaining: number;
  readonly globalReservedCount: number;
  readonly overflowMode: OverflowMode;
  readonly fallbackRedirectUrl: string | null;
  readonly autoPromoteWaitlist: boolean;
  readonly segments: readonly SegmentQuotaState[];
  readonly waitlistCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReserveQuotaInput {
  readonly campaignId: string;
  readonly submissionKey: string;
  readonly respondentId: string;
  readonly segmentKey?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface R03QuotaReachedWebhook {
  readonly eventId: string;
  readonly eventType: "quota.reached";
  readonly schemaVersion: "r03.v1";
  readonly tenantId: string;
  readonly campaignId: string;
  readonly scope: QuotaScope;
  readonly segmentKey: string | null;
  readonly remaining: 0;
  readonly overflowMode: OverflowMode;
  readonly fallbackRedirectUrl: string | null;
  readonly emittedAt: string;
  readonly payloadHash: string;
}

export interface WaitlistEntry {
  readonly entryId: string;
  readonly campaignId: string;
  readonly tenantId: string;
  readonly submissionKey: string;
  readonly respondentId: string;
  readonly segmentKey: string | null;
  readonly position: number;
  readonly status: WaitlistEntryStatus;
  readonly enqueuedAt: string;
  readonly promotedAt: string | null;
}

export interface QuotaReservationRecord {
  readonly reservationId: string;
  readonly campaignId: string;
  readonly tenantId: string;
  readonly submissionKey: string;
  readonly respondentId: string;
  readonly segmentKey: string | null;
  readonly status: QuotaReservationStatus;
  readonly waitlistPosition: number | null;
  readonly redirectUrl: string | null;
  readonly createdAt: string;
  readonly releasedAt: string | null;
}

export interface ReserveQuotaResult {
  readonly outcome: "reserved" | "waitlisted" | "redirected";
  readonly idempotentReplay: boolean;
  readonly reservation: QuotaReservationRecord;
  readonly waitlistPosition: number | null;
  readonly redirectUrl: string | null;
  readonly globalRemaining: number;
  readonly segmentRemaining: number | null;
  readonly emittedWebhooks: readonly R03QuotaReachedWebhook[];
}

export interface ReleaseReservationInput {
  readonly campaignId: string;
  readonly submissionKey: string;
  readonly promoteWaitlist?: boolean;
}

export interface ReleaseReservationResult {
  readonly released: boolean;
  readonly idempotentReplay: boolean;
  readonly reservation: QuotaReservationRecord;
  readonly promotedEntry: WaitlistEntry | null;
  readonly promotedReservation: QuotaReservationRecord | null;
  readonly globalRemaining: number;
  readonly segmentRemaining: number | null;
}

export class QuotaWaitlistError extends Error {
  public readonly code: QuotaErrorCode;
  public readonly statusCode: number;

  public constructor(code: QuotaErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "QuotaWaitlistError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
