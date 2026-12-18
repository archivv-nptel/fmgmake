import {
  type AbuseGuardDetails,
  type AcceptOfferInput,
  CANCEL_REASONS,
  type CancelReason,
  type ChurnCancelRouterErrorCode,
  type DeclineOfferInput,
  type ListLedgerFilters,
  type OfferDecisionResult,
  type R03R26EventPayload,
  type R03R26EventType,
  R03_R26_SCHEMA_VERSION,
  type R20BillingAction,
  type ReasonConversionMetrics,
  type RouteSaveOfferInput,
  type RouteSaveOfferResult,
  SAVE_OFFER_ACTION_TYPES,
  type SaveOffer,
  type SaveOfferActionType,
  type SaveOfferConversionMetrics,
  type SaveOfferLedgerEntry,
} from "./types";

const ABUSE_GUARD_WINDOW_DAYS = 365;
const MS_PER_DAY = 86_400_000;
const ABUSE_GUARD_WINDOW_MS = ABUSE_GUARD_WINDOW_DAYS * MS_PER_DAY;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const DEFAULT_R38_REASON_TAGS: Readonly<Record<CancelReason, string>> = {
  too_expensive: "R38_PRICE_SENSITIVITY",
  missing_feature: "R38_FEATURE_GAP",
  seasonal_pause: "R38_SEASONAL_PAUSE",
  switching_competitor: "R38_COMPETITOR_SWITCH",
  low_usage: "R38_LOW_ADOPTION",
  other: "R38_OTHER",
};

export function fnv1aHex(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export class ChurnCancelRouterError extends Error {
  readonly code: ChurnCancelRouterErrorCode;
  readonly httpStatus: number;

  constructor(code: ChurnCancelRouterErrorCode, message: string, httpStatus: number) {
    super(message);
    this.name = "ChurnCancelRouterError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function isCancelReason(value: unknown): value is CancelReason {
  if (typeof value !== "string") {
    return false;
  }
  return (CANCEL_REASONS as readonly string[]).includes(value);
}

export function isMonetaryOrPauseAction(actionType: SaveOfferActionType): boolean {
  return actionType === "discount_pct" || actionType === "pause_subscription";
}

function parseTimestampMs(
  isoValue: string | undefined,
  fallbackNow: () => Date
): { iso: string; ms: number } {
  if (isoValue === undefined) {
    const now = fallbackNow();
    return { iso: now.toISOString(), ms: now.getTime() };
  }
  const parsed = Date.parse(isoValue);
  if (!Number.isFinite(parsed)) {
    throw new ChurnCancelRouterError("INVALID_INPUT", `Invalid ISO timestamp: ${isoValue}`, 400);
  }
  return { iso: new Date(parsed).toISOString(), ms: parsed };
}

function requireNonEmptyString(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ChurnCancelRouterError("INVALID_INPUT", `${fieldName} must be a non-empty string`, 400);
  }
  return trimmed;
}

function roundRate(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

function buildOfferForAction(
  actionType: SaveOfferActionType,
  cancelReason: CancelReason,
  idempotencySeed: string
): SaveOffer {
  const idempotencyKey = `r20_${fnv1aHex(`${idempotencySeed}:${actionType}`)}`;

  switch (actionType) {
    case "discount_pct": {
      const discountPct = cancelReason === "switching_competitor" ? 30 : 25;
      const durationMonths = 3;
      const billingAction: R20BillingAction = {
        actionType,
        isMonetaryOrPause: true,
        discountPct,
        durationMonths,
        idempotencyKey,
      };
      return {
        actionType,
        headline: `Save ${discountPct}% for the next ${durationMonths} months`,
        description: `Apply a ${discountPct}% retention discount for ${durationMonths} billing cycles via R20.`,
        billingAction,
      };
    }
    case "pause_subscription": {
      const pauseDays = 60;
      const billingAction: R20BillingAction = {
        actionType,
        isMonetaryOrPause: true,
        pauseDays,
        idempotencyKey,
      };
      return {
        actionType,
        headline: `Pause your subscription for ${pauseDays} days`,
        description: `Keep your workspace intact with billing paused for ${pauseDays} days via R20.`,
        billingAction,
      };
    }
    case "downgrade_plan": {
      const targetPlanTier = "starter";
      const billingAction: R20BillingAction = {
        actionType,
        isMonetaryOrPause: false,
        targetPlanTier,
        idempotencyKey,
      };
      return {
        actionType,
        headline: "Switch to the Starter plan",
        description: "Move to a lighter plan tier matched to lower monthly usage via R20.",
        billingAction,
      };
    }
    case "concierge_call": {
      const conciergeQueue =
        cancelReason === "missing_feature" ? "product_specialist" : "retention_concierge";
      const billingAction: R20BillingAction = {
        actionType,
        isMonetaryOrPause: false,
        conciergeQueue,
        idempotencyKey,
      };
      return {
        actionType,
        headline: "Book a 1-on-1 concierge walkthrough",
        description: "Connect with a specialist to review workflows, roadmap items, or plan options.",
        billingAction,
      };
    }
    case "none": {
      const billingAction: R20BillingAction = {
        actionType,
        isMonetaryOrPause: false,
        idempotencyKey,
      };
      return {
        actionType,
        headline: "Proceed with cancellation",
        description: "No save offer is eligible for this cancellation request.",
        billingAction,
      };
    }
    default: {
      const exhaustive: never = actionType;
      throw new ChurnCancelRouterError(
        "INVALID_INPUT",
        `Unsupported save offer action: ${String(exhaustive)}`,
        400
      );
    }
  }
}

function selectPrimaryAction(cancelReason: CancelReason): SaveOfferActionType {
  switch (cancelReason) {
    case "too_expensive":
      return "discount_pct";
    case "switching_competitor":
      return "discount_pct";
    case "seasonal_pause":
      return "pause_subscription";
    case "low_usage":
      return "downgrade_plan";
    case "missing_feature":
      return "concierge_call";
    case "other":
      return "none";
    default: {
      const exhaustive: never = cancelReason;
      throw new ChurnCancelRouterError(
        "INVALID_INPUT",
        `Unsupported cancel reason: ${String(exhaustive)}`,
        400
      );
    }
  }
}

function selectAbuseGuardFallbackAction(cancelReason: CancelReason): SaveOfferActionType {
  switch (cancelReason) {
    case "too_expensive":
    case "switching_competitor":
      return "concierge_call";
    case "seasonal_pause":
    case "missing_feature":
    case "low_usage":
    case "other":
      return "none";
    default: {
      const exhaustive: never = cancelReason;
      throw new ChurnCancelRouterError(
        "INVALID_INPUT",
        `Unsupported cancel reason: ${String(exhaustive)}`,
        400
      );
    }
  }
}

function buildEventPayload(params: {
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
}): R03R26EventPayload {
  const hashInput = [
    R03_R26_SCHEMA_VERSION,
    params.eventType,
    params.occurredAt,
    params.tenantId,
    params.accountId,
    params.subscriptionId,
    params.offerId,
    params.cancelReason,
    params.r38ReasonTag,
    params.r20ActionType,
    String(params.abuseGuardTriggered),
    String(params.proceedToCancel),
  ].join("|");
  const payloadHash = fnv1aHex(hashInput);
  return {
    eventId: `evt_${payloadHash}`,
    schemaVersion: R03_R26_SCHEMA_VERSION,
    eventType: params.eventType,
    occurredAt: params.occurredAt,
    tenantId: params.tenantId,
    accountId: params.accountId,
    subscriptionId: params.subscriptionId,
    offerId: params.offerId,
    cancelReason: params.cancelReason,
    r38ReasonTag: params.r38ReasonTag,
    r20ActionType: params.r20ActionType,
    abuseGuardTriggered: params.abuseGuardTriggered,
    proceedToCancel: params.proceedToCancel,
    payloadHash,
  };
}

function computeAuditHash(entry: {
  readonly offerId: string;
  readonly tenantId: string;
  readonly accountId: string;
  readonly subscriptionId: string;
  readonly cancelReason: CancelReason;
  readonly r38ReasonTag: string;
  readonly actionType: SaveOfferActionType;
  readonly status: string;
  readonly abuseGuardTriggered: boolean;
  readonly createdAt: string;
  readonly decidedAt?: string;
}): string {
  const material = [
    entry.offerId,
    entry.tenantId,
    entry.accountId,
    entry.subscriptionId,
    entry.cancelReason,
    entry.r38ReasonTag,
    entry.actionType,
    entry.status,
    String(entry.abuseGuardTriggered),
    entry.createdAt,
    entry.decidedAt ?? "",
  ].join("|");
  return fnv1aHex(material);
}

export class ChurnCancelRouterService {
  private readonly ledger = new Map<string, SaveOfferLedgerEntry>();
  private readonly nowProvider: () => Date;
  private sequence = 0;

  constructor(nowProvider: () => Date = () => new Date()) {
    this.nowProvider = nowProvider;
  }

  private findRecentAcceptedMonetaryOffer(
    tenantId: string,
    accountId: string,
    referenceTimeMs: number
  ): SaveOfferLedgerEntry | undefined {
    const candidates: SaveOfferLedgerEntry[] = [];
    for (const entry of this.ledger.values()) {
      if (
        entry.tenantId === tenantId &&
        entry.accountId === accountId &&
        entry.status === "accepted" &&
        entry.routedOffer.billingAction.isMonetaryOrPause &&
        entry.decidedAt !== undefined
      ) {
        const acceptedMs = Date.parse(entry.decidedAt);
        const elapsedMs = referenceTimeMs - acceptedMs;
        if (Number.isFinite(acceptedMs) && elapsedMs >= 0 && elapsedMs < ABUSE_GUARD_WINDOW_MS) {
          candidates.push(entry);
        }
      }
    }

    if (candidates.length === 0) {
      return undefined;
    }

    const sorted = candidates.toSorted((left, right) => {
      const leftMs = Date.parse(left.decidedAt ?? left.createdAt);
      const rightMs = Date.parse(right.decidedAt ?? right.createdAt);
      if (rightMs !== leftMs) {
        return rightMs - leftMs;
      }
      return left.offerId.localeCompare(right.offerId);
    });

    return sorted[0];
  }

  routeSaveOffer(input: RouteSaveOfferInput): RouteSaveOfferResult {
    const tenantId = requireNonEmptyString(input.tenantId, "tenantId");
    const accountId = requireNonEmptyString(input.accountId, "accountId");
    const subscriptionId = requireNonEmptyString(input.subscriptionId, "subscriptionId");

    if (!isCancelReason(input.cancelReason)) {
      throw new ChurnCancelRouterError(
        "INVALID_INPUT",
        `Unsupported cancelReason: ${String(input.cancelReason)}`,
        400
      );
    }

    const { iso: createdAt, ms: createdAtMs } = parseTimestampMs(input.occurredAt, this.nowProvider);
    const r38ReasonTag =
      input.r38ReasonTag !== undefined && input.r38ReasonTag.trim().length > 0
        ? input.r38ReasonTag.trim()
        : DEFAULT_R38_REASON_TAGS[input.cancelReason];

    const primaryAction = selectPrimaryAction(input.cancelReason);
    let finalAction: SaveOfferActionType = primaryAction;
    let abuseGuardTriggered = false;
    let abuseGuardDetails: AbuseGuardDetails | undefined;

    if (isMonetaryOrPauseAction(primaryAction)) {
      const priorAccepted = this.findRecentAcceptedMonetaryOffer(tenantId, accountId, createdAtMs);
      if (priorAccepted !== undefined && priorAccepted.decidedAt !== undefined) {
        abuseGuardTriggered = true;
        finalAction = selectAbuseGuardFallbackAction(input.cancelReason);
        const priorMs = Date.parse(priorAccepted.decidedAt);
        const eligibleAgainAt = new Date(priorMs + ABUSE_GUARD_WINDOW_MS).toISOString();
        abuseGuardDetails = {
          reason: "r20_annual_offer_limit_reached",
          windowDays: ABUSE_GUARD_WINDOW_DAYS,
          priorAcceptedOfferId: priorAccepted.offerId,
          priorAcceptedAt: priorAccepted.decidedAt,
          eligibleAgainAt,
          blockedActionType: primaryAction,
          fallbackActionType: finalAction,
        };
      }
    }

    this.sequence += 1;
    const offerSeed = `${tenantId}:${accountId}:${subscriptionId}:${createdAt}:${this.sequence}`;
    const offerId = `so_${fnv1aHex(offerSeed)}_${this.sequence}`;
    const routedOffer = buildOfferForAction(finalAction, input.cancelReason, offerSeed);

    const routedEvent = buildEventPayload({
      eventType: "churn.save_offer.routed",
      occurredAt: createdAt,
      tenantId,
      accountId,
      subscriptionId,
      offerId,
      cancelReason: input.cancelReason,
      r38ReasonTag,
      r20ActionType: routedOffer.actionType,
      abuseGuardTriggered,
      proceedToCancel: routedOffer.actionType === "none",
    });

    const auditHash = computeAuditHash({
      offerId,
      tenantId,
      accountId,
      subscriptionId,
      cancelReason: input.cancelReason,
      r38ReasonTag,
      actionType: routedOffer.actionType,
      status: "offered",
      abuseGuardTriggered,
      createdAt,
    });

    const entry: SaveOfferLedgerEntry = {
      offerId,
      tenantId,
      accountId,
      subscriptionId,
      cancelReason: input.cancelReason,
      r38ReasonTag,
      ...(input.verbatimFeedback !== undefined ? { verbatimFeedback: input.verbatimFeedback } : {}),
      routedOffer,
      status: "offered",
      abuseGuardTriggered,
      ...(abuseGuardDetails !== undefined ? { abuseGuardDetails } : {}),
      createdAt,
      auditHash,
      events: [routedEvent],
    };

    this.ledger.set(offerId, entry);
    return { entry, event: routedEvent };
  }

  acceptOffer(input: AcceptOfferInput): OfferDecisionResult {
    const tenantId = requireNonEmptyString(input.tenantId, "tenantId");
    const offerId = requireNonEmptyString(input.offerId, "offerId");
    const existing = this.getLedgerEntry(tenantId, offerId);

    if (existing.status !== "offered") {
      throw new ChurnCancelRouterError(
        "INVALID_OFFER_TRANSITION",
        `Offer ${offerId} is already ${existing.status}`,
        409
      );
    }

    if (existing.routedOffer.actionType === "none") {
      throw new ChurnCancelRouterError(
        "INVALID_OFFER_TRANSITION",
        `Offer ${offerId} has actionType "none" and cannot be accepted`,
        409
      );
    }

    const { iso: decidedAt, ms: decidedAtMs } = parseTimestampMs(input.decidedAt, this.nowProvider);

    if (existing.routedOffer.billingAction.isMonetaryOrPause) {
      const priorAccepted = this.findRecentAcceptedMonetaryOffer(tenantId, existing.accountId, decidedAtMs);
      if (priorAccepted !== undefined) {
        throw new ChurnCancelRouterError(
          "ABUSE_GUARD_BLOCKED",
          `Account ${existing.accountId} already accepted a monetary or pause offer within the last ${ABUSE_GUARD_WINDOW_DAYS} days`,
          409
        );
      }
    }

    const acceptedEvent = buildEventPayload({
      eventType: "churn.save_offer.accepted",
      occurredAt: decidedAt,
      tenantId: existing.tenantId,
      accountId: existing.accountId,
      subscriptionId: existing.subscriptionId,
      offerId: existing.offerId,
      cancelReason: existing.cancelReason,
      r38ReasonTag: existing.r38ReasonTag,
      r20ActionType: existing.routedOffer.actionType,
      abuseGuardTriggered: existing.abuseGuardTriggered,
      proceedToCancel: false,
    });

    const auditHash = computeAuditHash({
      offerId: existing.offerId,
      tenantId: existing.tenantId,
      accountId: existing.accountId,
      subscriptionId: existing.subscriptionId,
      cancelReason: existing.cancelReason,
      r38ReasonTag: existing.r38ReasonTag,
      actionType: existing.routedOffer.actionType,
      status: "accepted",
      abuseGuardTriggered: existing.abuseGuardTriggered,
      createdAt: existing.createdAt,
      decidedAt,
    });

    const updated: SaveOfferLedgerEntry = {
      ...existing,
      status: "accepted",
      decidedAt,
      ...(input.decisionActor !== undefined ? { decisionActor: input.decisionActor } : {}),
      ...(input.decisionNote !== undefined ? { decisionNote: input.decisionNote } : {}),
      auditHash,
      events: [...existing.events, acceptedEvent],
    };

    this.ledger.set(offerId, updated);
    return { entry: updated, event: acceptedEvent };
  }

  declineOffer(input: DeclineOfferInput): OfferDecisionResult {
    const tenantId = requireNonEmptyString(input.tenantId, "tenantId");
    const offerId = requireNonEmptyString(input.offerId, "offerId");
    const existing = this.getLedgerEntry(tenantId, offerId);

    if (existing.status !== "offered") {
      throw new ChurnCancelRouterError(
        "INVALID_OFFER_TRANSITION",
        `Offer ${offerId} is already ${existing.status}`,
        409
      );
    }

    const { iso: decidedAt } = parseTimestampMs(input.decidedAt, this.nowProvider);

    const declinedEvent = buildEventPayload({
      eventType: "churn.save_offer.declined",
      occurredAt: decidedAt,
      tenantId: existing.tenantId,
      accountId: existing.accountId,
      subscriptionId: existing.subscriptionId,
      offerId: existing.offerId,
      cancelReason: existing.cancelReason,
      r38ReasonTag: existing.r38ReasonTag,
      r20ActionType: existing.routedOffer.actionType,
      abuseGuardTriggered: existing.abuseGuardTriggered,
      proceedToCancel: true,
    });

    const auditHash = computeAuditHash({
      offerId: existing.offerId,
      tenantId: existing.tenantId,
      accountId: existing.accountId,
      subscriptionId: existing.subscriptionId,
      cancelReason: existing.cancelReason,
      r38ReasonTag: existing.r38ReasonTag,
      actionType: existing.routedOffer.actionType,
      status: "declined",
      abuseGuardTriggered: existing.abuseGuardTriggered,
      createdAt: existing.createdAt,
      decidedAt,
    });

    const updated: SaveOfferLedgerEntry = {
      ...existing,
      status: "declined",
      decidedAt,
      ...(input.decisionActor !== undefined ? { decisionActor: input.decisionActor } : {}),
      ...(input.decisionNote !== undefined ? { decisionNote: input.decisionNote } : {}),
      auditHash,
      events: [...existing.events, declinedEvent],
    };

    this.ledger.set(offerId, updated);
    return { entry: updated, event: declinedEvent };
  }

  getLedgerEntry(tenantId: string, offerId: string): SaveOfferLedgerEntry {
    const normalizedTenant = requireNonEmptyString(tenantId, "tenantId");
    const normalizedOfferId = requireNonEmptyString(offerId, "offerId");
    const entry = this.ledger.get(normalizedOfferId);

    if (entry === undefined) {
      throw new ChurnCancelRouterError("OFFER_NOT_FOUND", `Offer ${normalizedOfferId} not found`, 404);
    }

    if (entry.tenantId !== normalizedTenant) {
      throw new ChurnCancelRouterError(
        "FORBIDDEN_CROSS_TENANT",
        `Offer ${normalizedOfferId} does not belong to tenant ${normalizedTenant}`,
        403
      );
    }

    return entry;
  }

  listLedger(tenantId: string, filters?: ListLedgerFilters): readonly SaveOfferLedgerEntry[] {
    const normalizedTenant = requireNonEmptyString(tenantId, "tenantId");
    const matches: SaveOfferLedgerEntry[] = [];

    for (const entry of this.ledger.values()) {
      if (entry.tenantId !== normalizedTenant) {
        continue;
      }
      if (filters?.accountId !== undefined && entry.accountId !== filters.accountId) {
        continue;
      }
      if (filters?.status !== undefined && entry.status !== filters.status) {
        continue;
      }
      matches.push(entry);
    }

    return matches.toSorted((left, right) => {
      const rightMs = Date.parse(right.createdAt);
      const leftMs = Date.parse(left.createdAt);
      if (rightMs !== leftMs) {
        return rightMs - leftMs;
      }
      return left.offerId.localeCompare(right.offerId);
    });
  }

  getConversionMetrics(tenantId: string): SaveOfferConversionMetrics {
    const entries = this.listLedger(tenantId);
    let totalActionableOffers = 0;
    let totalAccepted = 0;
    let totalDeclined = 0;
    let totalPending = 0;
    let abuseGuardBlockedCount = 0;

    const reasonBuckets = new Map<
      CancelReason,
      { offered: number; accepted: number; declined: number; pending: number }
    >();
    for (const reason of CANCEL_REASONS) {
      reasonBuckets.set(reason, { offered: 0, accepted: 0, declined: 0, pending: 0 });
    }

    const actionCounts = new Map<SaveOfferActionType, number>();
    for (const actionType of SAVE_OFFER_ACTION_TYPES) {
      actionCounts.set(actionType, 0);
    }

    for (const entry of entries) {
      if (entry.routedOffer.actionType !== "none") {
        totalActionableOffers += 1;
      }
      if (entry.abuseGuardTriggered) {
        abuseGuardBlockedCount += 1;
      }

      const currentActionCount = actionCounts.get(entry.routedOffer.actionType) ?? 0;
      actionCounts.set(entry.routedOffer.actionType, currentActionCount + 1);

      const bucket = reasonBuckets.get(entry.cancelReason);
      if (bucket !== undefined) {
        bucket.offered += 1;
        switch (entry.status) {
          case "accepted":
            totalAccepted += 1;
            bucket.accepted += 1;
            break;
          case "declined":
            totalDeclined += 1;
            bucket.declined += 1;
            break;
          case "offered":
            totalPending += 1;
            bucket.pending += 1;
            break;
          default: {
            const exhaustive: never = entry.status;
            throw new ChurnCancelRouterError("INVALID_INPUT", `Unknown status: ${String(exhaustive)}`, 500);
          }
        }
      }
    }

    const buildReasonMetric = (reason: CancelReason): ReasonConversionMetrics => {
      const bucket = reasonBuckets.get(reason) ?? {
        offered: 0,
        accepted: 0,
        declined: 0,
        pending: 0,
      };
      const decided = bucket.accepted + bucket.declined;
      return {
        offered: bucket.offered,
        accepted: bucket.accepted,
        declined: bucket.declined,
        pending: bucket.pending,
        saveConversionRate: roundRate(bucket.accepted, decided),
      };
    };

    const byReason: Record<CancelReason, ReasonConversionMetrics> = {
      too_expensive: buildReasonMetric("too_expensive"),
      missing_feature: buildReasonMetric("missing_feature"),
      seasonal_pause: buildReasonMetric("seasonal_pause"),
      switching_competitor: buildReasonMetric("switching_competitor"),
      low_usage: buildReasonMetric("low_usage"),
      other: buildReasonMetric("other"),
    };

    const byActionType: Record<SaveOfferActionType, number> = {
      discount_pct: actionCounts.get("discount_pct") ?? 0,
      pause_subscription: actionCounts.get("pause_subscription") ?? 0,
      downgrade_plan: actionCounts.get("downgrade_plan") ?? 0,
      concierge_call: actionCounts.get("concierge_call") ?? 0,
      none: actionCounts.get("none") ?? 0,
    };

    const decidedCount = totalAccepted + totalDeclined;

    return {
      tenantId: tenantId.trim(),
      totalSessions: entries.length,
      totalActionableOffers,
      totalAccepted,
      totalDeclined,
      totalPending,
      abuseGuardBlockedCount,
      saveConversionRate: roundRate(totalAccepted, decidedCount),
      overallSaveRate: roundRate(totalAccepted, entries.length),
      byReason,
      byActionType,
    };
  }
}
