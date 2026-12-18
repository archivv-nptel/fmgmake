export type RebacRole = "owner" | "admin" | "billing_admin" | "analyst" | "member";

export interface RebacActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly RebacRole[];
  readonly permissions: readonly string[];
}

export type BotShieldReason = "high_bot_score" | "honeypot_tripped" | "duplicate_idempotency_key";

export interface BotShieldSignals {
  readonly botScore: number;
  readonly honeypotTripped: boolean;
  readonly idempotencyKey: string;
  readonly sourceIpHash?: string;
}

export interface MeteringPlanConfig {
  readonly planId: string;
  readonly includedResponses: number;
  readonly overageRateCentsPerThousand: number;
  readonly maxBotScore: number;
}

export interface ResponseSubmissionInput {
  readonly responseId: string;
  readonly formId: string;
  readonly billingPeriod: string;
  readonly monthlyActiveUsersObserved: number;
  readonly signals: BotShieldSignals;
  readonly recordedAt?: string;
}

export type LedgerEntryStatus = "metered" | "shielded";

export interface UsageLedgerEntry {
  readonly entryId: string;
  readonly sequence: number;
  readonly tenantId: string;
  readonly billingPeriod: string;
  readonly responseId: string;
  readonly formId: string;
  readonly idempotencyKey: string;
  readonly status: LedgerEntryStatus;
  readonly shieldReasons: readonly BotShieldReason[];
  readonly billableUnits: 0 | 1;
  readonly monthlyActiveUsersObserved: number;
  readonly recordedAt: string;
  readonly previousHash: string;
  readonly chainHash: string;
}

export interface MeteringDecision {
  readonly accepted: boolean;
  readonly billable: boolean;
  readonly entry: UsageLedgerEntry;
}

export interface ChainVerificationResult {
  readonly valid: boolean;
  readonly checkedEntries: number;
  readonly brokenAtSequence: number | null;
}

export interface R20BillingExportSummary {
  readonly exportVersion: "r20.v1";
  readonly tenantId: string;
  readonly billingPeriod: string;
  readonly planId: string;
  readonly totalSubmissionsReceived: number;
  readonly shieldedBotFloodCount: number;
  readonly billableResponses: number;
  readonly includedResponses: number;
  readonly overageResponses: number;
  readonly responseOverageCents: number;
  readonly monthlyActiveUsersObserved: number;
  readonly mtuOverageCents: 0;
  readonly totalOverageCents: number;
  readonly headChainHash: string;
  readonly exportChecksum: string;
  readonly generatedAt: string;
}

export interface PurgeLedgerResult {
  readonly tenantId: string;
  readonly billingPeriod: string | null;
  readonly removedCount: number;
}

export type MeteringErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "TENANT_MISMATCH" | "INVALID_INPUT";
