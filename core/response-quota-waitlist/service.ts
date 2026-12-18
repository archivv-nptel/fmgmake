import {
  type CampaignQuotaSnapshot,
  type CreateCampaignQuotaInput,
  type OverflowMode,
  type QuotaReservationRecord,
  type QuotaScope,
  QuotaWaitlistError,
  type R03QuotaReachedWebhook,
  type ReleaseReservationInput,
  type ReleaseReservationResult,
  type ReserveQuotaInput,
  type ReserveQuotaResult,
  type SegmentQuotaConfig,
  type SegmentQuotaState,
  type WaitlistEntry,
} from "./types";

interface MutableSegmentState {
  readonly segmentKey: string;
  readonly limit: number;
  remaining: number;
  reservedCount: number;
  readonly fallbackRedirectUrl: string | null;
}

interface MutableReservation {
  readonly reservationId: string;
  readonly campaignId: string;
  readonly tenantId: string;
  readonly submissionKey: string;
  readonly respondentId: string;
  readonly segmentKey: string | null;
  status: "reserved" | "waitlisted" | "redirected" | "released";
  waitlistPosition: number | null;
  redirectUrl: string | null;
  readonly createdAt: string;
  releasedAt: string | null;
}

interface MutableWaitlistEntry {
  readonly entryId: string;
  readonly campaignId: string;
  readonly tenantId: string;
  readonly submissionKey: string;
  readonly respondentId: string;
  readonly segmentKey: string | null;
  position: number;
  status: "waiting" | "promoted" | "canceled";
  readonly enqueuedAt: string;
  promotedAt: string | null;
}

interface MutableCampaign {
  readonly campaignId: string;
  readonly tenantId: string;
  readonly globalLimit: number;
  globalRemaining: number;
  globalReservedCount: number;
  readonly overflowMode: OverflowMode;
  readonly fallbackRedirectUrl: string | null;
  readonly autoPromoteWaitlist: boolean;
  readonly segments: Map<string, MutableSegmentState>;
  readonly reservationsByKey: Map<string, MutableReservation>;
  readonly waitlist: MutableWaitlistEntry[];
  readonly emittedWebhooks: R03QuotaReachedWebhook[];
  readonly webhookScopesEmitted: Set<string>;
  readonly createdAt: string;
  updatedAt: string;
}

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function fnv1aHex(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function validateNonEmpty(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be a non-empty string`);
  }
  return trimmed;
}

function validateNonNegativeInt(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be a non-negative integer`);
  }
}

function validateOptionalUrl(url: string | undefined, field: string): string | null {
  if (url === undefined) {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
    throw new QuotaWaitlistError("INVALID_INPUT", 400, `${field} must be an http(s) URL`);
  }
  return trimmed;
}

function buildSegmentsMap(
  segments: readonly SegmentQuotaConfig[] | undefined
): Map<string, MutableSegmentState> {
  const map = new Map<string, MutableSegmentState>();
  if (segments === undefined) {
    return map;
  }
  for (const seg of segments) {
    const key = validateNonEmpty(seg.segmentKey, "segmentKey");
    validateNonNegativeInt(seg.limit, `segments.${key}.limit`);
    if (map.has(key)) {
      throw new QuotaWaitlistError("INVALID_INPUT", 400, `Duplicate segmentKey: ${key}`);
    }
    const redirectUrl = validateOptionalUrl(seg.fallbackRedirectUrl, `segments.${key}.fallbackRedirectUrl`);
    map.set(key, {
      segmentKey: key,
      limit: seg.limit,
      remaining: seg.limit,
      reservedCount: 0,
      fallbackRedirectUrl: redirectUrl,
    });
  }
  return map;
}

function cloneSegment(seg: MutableSegmentState): SegmentQuotaState {
  return {
    segmentKey: seg.segmentKey,
    limit: seg.limit,
    remaining: seg.remaining,
    reservedCount: seg.reservedCount,
    fallbackRedirectUrl: seg.fallbackRedirectUrl,
  };
}

function cloneReservation(rec: MutableReservation): QuotaReservationRecord {
  return {
    reservationId: rec.reservationId,
    campaignId: rec.campaignId,
    tenantId: rec.tenantId,
    submissionKey: rec.submissionKey,
    respondentId: rec.respondentId,
    segmentKey: rec.segmentKey,
    status: rec.status,
    waitlistPosition: rec.waitlistPosition,
    redirectUrl: rec.redirectUrl,
    createdAt: rec.createdAt,
    releasedAt: rec.releasedAt,
  };
}

function cloneWaitlistEntry(entry: MutableWaitlistEntry): WaitlistEntry {
  return {
    entryId: entry.entryId,
    campaignId: entry.campaignId,
    tenantId: entry.tenantId,
    submissionKey: entry.submissionKey,
    respondentId: entry.respondentId,
    segmentKey: entry.segmentKey,
    position: entry.position,
    status: entry.status,
    enqueuedAt: entry.enqueuedAt,
    promotedAt: entry.promotedAt,
  };
}

function buildSnapshot(campaign: MutableCampaign): CampaignQuotaSnapshot {
  const sortedSegments = Array.from(campaign.segments.values())
    .map(cloneSegment)
    .toSorted((a, b) => a.segmentKey.localeCompare(b.segmentKey));
  let waitingCount = 0;
  for (const entry of campaign.waitlist) {
    if (entry.status === "waiting") {
      waitingCount += 1;
    }
  }
  return {
    campaignId: campaign.campaignId,
    tenantId: campaign.tenantId,
    globalLimit: campaign.globalLimit,
    globalRemaining: campaign.globalRemaining,
    globalReservedCount: campaign.globalReservedCount,
    overflowMode: campaign.overflowMode,
    fallbackRedirectUrl: campaign.fallbackRedirectUrl,
    autoPromoteWaitlist: campaign.autoPromoteWaitlist,
    segments: sortedSegments,
    waitlistCount: waitingCount,
    createdAt: campaign.createdAt,
    updatedAt: campaign.updatedAt,
  };
}

function recomputeWaitlistPositions(campaign: MutableCampaign): void {
  let pos = 1;
  for (const entry of campaign.waitlist) {
    if (entry.status === "waiting") {
      entry.position = pos;
      const reservation = campaign.reservationsByKey.get(entry.submissionKey);
      if (reservation !== undefined && reservation.status === "waitlisted") {
        reservation.waitlistPosition = pos;
      }
      pos += 1;
    } else {
      entry.position = 0;
    }
  }
}

export class ResponseQuotaWaitlistService {
  private readonly campaigns = new Map<string, MutableCampaign>();
  private readonly nowProvider: () => Date;
  private sequence = 0;

  public constructor(nowProvider?: () => Date) {
    this.nowProvider = nowProvider ?? (() => new Date());
  }

  public createCampaign(tenantId: string, input: CreateCampaignQuotaInput): CampaignQuotaSnapshot {
    const cleanTenantId = validateNonEmpty(tenantId, "tenantId");
    const campaignId = validateNonEmpty(input.campaignId, "campaignId");
    validateNonNegativeInt(input.globalLimit, "globalLimit");

    const existing = this.campaigns.get(campaignId);
    if (existing !== undefined) {
      if (existing.tenantId !== cleanTenantId) {
        throw new QuotaWaitlistError("FORBIDDEN_TENANT", 403, "Cross-tenant campaign access denied");
      }
      throw new QuotaWaitlistError("CONFLICT", 409, `Campaign ${campaignId} already exists`);
    }

    const fallbackRedirectUrl = validateOptionalUrl(input.fallbackRedirectUrl, "fallbackRedirectUrl");
    const segments = buildSegmentsMap(input.segments);
    if (input.overflowMode === "redirect" && fallbackRedirectUrl === null) {
      throw new QuotaWaitlistError(
        "INVALID_INPUT",
        400,
        "fallbackRedirectUrl is required when overflowMode is redirect"
      );
    }

    const nowIso = this.nowProvider().toISOString();
    const campaign: MutableCampaign = {
      campaignId,
      tenantId: cleanTenantId,
      globalLimit: input.globalLimit,
      globalRemaining: input.globalLimit,
      globalReservedCount: 0,
      overflowMode: input.overflowMode,
      fallbackRedirectUrl,
      autoPromoteWaitlist: input.autoPromoteWaitlist ?? true,
      segments,
      reservationsByKey: new Map(),
      waitlist: [],
      emittedWebhooks: [],
      webhookScopesEmitted: new Set(),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.campaigns.set(campaignId, campaign);
    return buildSnapshot(campaign);
  }

  public getCampaign(tenantId: string, campaignId: string): CampaignQuotaSnapshot {
    const campaign = this.requireOwnedCampaign(tenantId, campaignId);
    return buildSnapshot(campaign);
  }

  public listCampaigns(tenantId: string): readonly CampaignQuotaSnapshot[] {
    const cleanTenantId = validateNonEmpty(tenantId, "tenantId");
    const results: CampaignQuotaSnapshot[] = [];
    for (const campaign of this.campaigns.values()) {
      if (campaign.tenantId === cleanTenantId) {
        results.push(buildSnapshot(campaign));
      }
    }
    return results.toSorted((a, b) => a.campaignId.localeCompare(b.campaignId));
  }

  public getWaitlist(tenantId: string, campaignId: string): readonly WaitlistEntry[] {
    const campaign = this.requireOwnedCampaign(tenantId, campaignId);
    return campaign.waitlist.map(cloneWaitlistEntry);
  }

  public getEmittedWebhooks(tenantId: string, campaignId: string): readonly R03QuotaReachedWebhook[] {
    const campaign = this.requireOwnedCampaign(tenantId, campaignId);
    return [...campaign.emittedWebhooks];
  }

  public reserveQuota(tenantId: string, input: ReserveQuotaInput): ReserveQuotaResult {
    const campaign = this.requireOwnedCampaign(tenantId, input.campaignId);
    const submissionKey = validateNonEmpty(input.submissionKey, "submissionKey");
    const respondentId = validateNonEmpty(input.respondentId, "respondentId");

    const existing = campaign.reservationsByKey.get(submissionKey);
    if (existing !== undefined) {
      return this.buildIdempotentReplay(campaign, existing);
    }

    const segment = this.resolveSegment(campaign, input.segmentKey);
    const globalAvailable = campaign.globalRemaining > 0;
    const segmentAvailable = segment === null || segment.remaining > 0;

    if (globalAvailable && segmentAvailable) {
      return this.commitAtomicDecrement(campaign, submissionKey, respondentId, segment);
    }

    return this.handleOverflowRouting(campaign, submissionKey, respondentId, segment);
  }

  public releaseReservation(tenantId: string, input: ReleaseReservationInput): ReleaseReservationResult {
    const campaign = this.requireOwnedCampaign(tenantId, input.campaignId);
    const submissionKey = validateNonEmpty(input.submissionKey, "submissionKey");
    const reservation = campaign.reservationsByKey.get(submissionKey);

    if (reservation === undefined) {
      throw new QuotaWaitlistError(
        "NOT_FOUND",
        404,
        `Reservation ${submissionKey} not found in campaign ${campaign.campaignId}`
      );
    }

    if (reservation.status === "released") {
      return this.buildReleaseReplay(campaign, reservation);
    }

    const nowIso = this.nowProvider().toISOString();
    const wasReserved = reservation.status === "reserved";
    const wasWaitlisted = reservation.status === "waitlisted";

    reservation.status = "released";
    reservation.waitlistPosition = null;
    reservation.releasedAt = nowIso;
    campaign.updatedAt = nowIso;

    if (wasWaitlisted) {
      this.cancelWaitlistEntry(campaign, submissionKey);
    }
    if (wasReserved) {
      this.restoreQuotaCounts(campaign, reservation.segmentKey);
    }

    const shouldPromote = input.promoteWaitlist ?? campaign.autoPromoteWaitlist;
    const promoted = shouldPromote ? this.tryPromoteNextWaitlisted(campaign, nowIso) : null;
    const segmentState =
      reservation.segmentKey === null ? null : (campaign.segments.get(reservation.segmentKey) ?? null);

    return {
      released: true,
      idempotentReplay: false,
      reservation: cloneReservation(reservation),
      promotedEntry: promoted === null ? null : promoted.entry,
      promotedReservation: promoted === null ? null : promoted.reservation,
      globalRemaining: campaign.globalRemaining,
      segmentRemaining: segmentState === null ? null : segmentState.remaining,
    };
  }

  private requireOwnedCampaign(tenantId: string, campaignId: string): MutableCampaign {
    const cleanTenantId = validateNonEmpty(tenantId, "tenantId");
    const cleanCampaignId = validateNonEmpty(campaignId, "campaignId");
    const campaign = this.campaigns.get(cleanCampaignId);
    if (campaign === undefined) {
      throw new QuotaWaitlistError("NOT_FOUND", 404, `Campaign ${cleanCampaignId} not found`);
    }
    if (campaign.tenantId !== cleanTenantId) {
      throw new QuotaWaitlistError("FORBIDDEN_TENANT", 403, "Cross-tenant campaign access denied");
    }
    return campaign;
  }

  private nextId(prefix: string, seed: string): string {
    this.sequence += 1;
    const digest = fnv1aHex(`${prefix}:${seed}:${String(this.sequence)}`);
    return `${prefix}_${digest}_${String(this.sequence)}`;
  }

  private resolveSegment(
    campaign: MutableCampaign,
    segmentKey: string | undefined
  ): MutableSegmentState | null {
    if (segmentKey === undefined) {
      return null;
    }
    const cleanKey = validateNonEmpty(segmentKey, "segmentKey");
    const segment = campaign.segments.get(cleanKey);
    if (segment === undefined) {
      throw new QuotaWaitlistError(
        "INVALID_INPUT",
        400,
        `Unknown segmentKey ${cleanKey} for campaign ${campaign.campaignId}`
      );
    }
    return segment;
  }

  private buildIdempotentReplay(campaign: MutableCampaign, existing: MutableReservation): ReserveQuotaResult {
    const segment =
      existing.segmentKey === null ? null : (campaign.segments.get(existing.segmentKey) ?? null);
    const outcome = existing.status === "released" ? "reserved" : existing.status;
    return {
      outcome,
      idempotentReplay: true,
      reservation: cloneReservation(existing),
      waitlistPosition: existing.waitlistPosition,
      redirectUrl: existing.redirectUrl,
      globalRemaining: campaign.globalRemaining,
      segmentRemaining: segment === null ? null : segment.remaining,
      emittedWebhooks: [],
    };
  }

  private buildReleaseReplay(
    campaign: MutableCampaign,
    reservation: MutableReservation
  ): ReleaseReservationResult {
    const segment =
      reservation.segmentKey === null ? null : (campaign.segments.get(reservation.segmentKey) ?? null);
    return {
      released: true,
      idempotentReplay: true,
      reservation: cloneReservation(reservation),
      promotedEntry: null,
      promotedReservation: null,
      globalRemaining: campaign.globalRemaining,
      segmentRemaining: segment === null ? null : segment.remaining,
    };
  }

  private commitAtomicDecrement(
    campaign: MutableCampaign,
    submissionKey: string,
    respondentId: string,
    segment: MutableSegmentState | null
  ): ReserveQuotaResult {
    const nowIso = this.nowProvider().toISOString();
    campaign.globalRemaining -= 1;
    campaign.globalReservedCount += 1;

    if (segment !== null) {
      segment.remaining -= 1;
      segment.reservedCount += 1;
    }

    const reservation: MutableReservation = {
      reservationId: this.nextId("res", `${campaign.campaignId}:${submissionKey}`),
      campaignId: campaign.campaignId,
      tenantId: campaign.tenantId,
      submissionKey,
      respondentId,
      segmentKey: segment === null ? null : segment.segmentKey,
      status: "reserved",
      waitlistPosition: null,
      redirectUrl: null,
      createdAt: nowIso,
      releasedAt: null,
    };

    campaign.reservationsByKey.set(submissionKey, reservation);
    campaign.updatedAt = nowIso;

    const emitted = this.emitQuotaReachedIfExhausted(campaign, segment, nowIso);

    return {
      outcome: "reserved",
      idempotentReplay: false,
      reservation: cloneReservation(reservation),
      waitlistPosition: null,
      redirectUrl: null,
      globalRemaining: campaign.globalRemaining,
      segmentRemaining: segment === null ? null : segment.remaining,
      emittedWebhooks: emitted,
    };
  }

  private handleOverflowRouting(
    campaign: MutableCampaign,
    submissionKey: string,
    respondentId: string,
    segment: MutableSegmentState | null
  ): ReserveQuotaResult {
    const nowIso = this.nowProvider().toISOString();
    const emitted = this.emitQuotaReachedIfExhausted(campaign, segment, nowIso);
    const segmentKey = segment === null ? null : segment.segmentKey;

    if (campaign.overflowMode === "redirect") {
      const redirectUrl = this.resolveRedirectUrl(campaign, segment);
      const reservation: MutableReservation = {
        reservationId: this.nextId("res", `${campaign.campaignId}:${submissionKey}`),
        campaignId: campaign.campaignId,
        tenantId: campaign.tenantId,
        submissionKey,
        respondentId,
        segmentKey,
        status: "redirected",
        waitlistPosition: null,
        redirectUrl,
        createdAt: nowIso,
        releasedAt: null,
      };
      campaign.reservationsByKey.set(submissionKey, reservation);
      campaign.updatedAt = nowIso;
      return {
        outcome: "redirected",
        idempotentReplay: false,
        reservation: cloneReservation(reservation),
        waitlistPosition: null,
        redirectUrl,
        globalRemaining: campaign.globalRemaining,
        segmentRemaining: segment === null ? null : segment.remaining,
        emittedWebhooks: emitted,
      };
    }

    const entry: MutableWaitlistEntry = {
      entryId: this.nextId("wl", `${campaign.campaignId}:${submissionKey}`),
      campaignId: campaign.campaignId,
      tenantId: campaign.tenantId,
      submissionKey,
      respondentId,
      segmentKey,
      position: 0,
      status: "waiting",
      enqueuedAt: nowIso,
      promotedAt: null,
    };
    campaign.waitlist.push(entry);

    const reservation: MutableReservation = {
      reservationId: this.nextId("res", `${campaign.campaignId}:${submissionKey}`),
      campaignId: campaign.campaignId,
      tenantId: campaign.tenantId,
      submissionKey,
      respondentId,
      segmentKey,
      status: "waitlisted",
      waitlistPosition: null,
      redirectUrl: null,
      createdAt: nowIso,
      releasedAt: null,
    };
    campaign.reservationsByKey.set(submissionKey, reservation);
    recomputeWaitlistPositions(campaign);
    campaign.updatedAt = nowIso;

    return {
      outcome: "waitlisted",
      idempotentReplay: false,
      reservation: cloneReservation(reservation),
      waitlistPosition: entry.position,
      redirectUrl: null,
      globalRemaining: campaign.globalRemaining,
      segmentRemaining: segment === null ? null : segment.remaining,
      emittedWebhooks: emitted,
    };
  }

  private resolveRedirectUrl(campaign: MutableCampaign, segment: MutableSegmentState | null): string | null {
    if (segment !== null && segment.fallbackRedirectUrl !== null) {
      return segment.fallbackRedirectUrl;
    }
    return campaign.fallbackRedirectUrl;
  }

  private emitQuotaReachedIfExhausted(
    campaign: MutableCampaign,
    segment: MutableSegmentState | null,
    emittedAt: string
  ): readonly R03QuotaReachedWebhook[] {
    const emitted: R03QuotaReachedWebhook[] = [];
    if (campaign.globalRemaining === 0) {
      const globalHook = this.emitScopeWebhookOnce(campaign, "global", null, emittedAt);
      if (globalHook !== null) {
        emitted.push(globalHook);
      }
    }
    if (segment !== null && segment.remaining === 0) {
      const segHook = this.emitScopeWebhookOnce(campaign, "segment", segment.segmentKey, emittedAt);
      if (segHook !== null) {
        emitted.push(segHook);
      }
    }
    return emitted;
  }

  private emitScopeWebhookOnce(
    campaign: MutableCampaign,
    scope: QuotaScope,
    segmentKey: string | null,
    emittedAt: string
  ): R03QuotaReachedWebhook | null {
    const scopeId = segmentKey === null ? scope : `${scope}:${segmentKey}`;
    if (campaign.webhookScopesEmitted.has(scopeId)) {
      return null;
    }
    campaign.webhookScopesEmitted.add(scopeId);
    const segment = segmentKey === null ? null : (campaign.segments.get(segmentKey) ?? null);
    const fallbackRedirectUrl = this.resolveRedirectUrl(campaign, segment);
    const hashSeed = `${campaign.tenantId}|${campaign.campaignId}|${scopeId}|${emittedAt}`;
    const webhook: R03QuotaReachedWebhook = {
      eventId: this.nextId("evt", hashSeed),
      eventType: "quota.reached",
      schemaVersion: "r03.v1",
      tenantId: campaign.tenantId,
      campaignId: campaign.campaignId,
      scope,
      segmentKey,
      remaining: 0,
      overflowMode: campaign.overflowMode,
      fallbackRedirectUrl,
      emittedAt,
      payloadHash: fnv1aHex(hashSeed),
    };
    campaign.emittedWebhooks.push(webhook);
    return webhook;
  }

  private cancelWaitlistEntry(campaign: MutableCampaign, submissionKey: string): void {
    for (const entry of campaign.waitlist) {
      if (entry.submissionKey === submissionKey && entry.status === "waiting") {
        entry.status = "canceled";
        entry.position = 0;
        break;
      }
    }
    recomputeWaitlistPositions(campaign);
  }

  private restoreQuotaCounts(campaign: MutableCampaign, segmentKey: string | null): void {
    if (campaign.globalRemaining < campaign.globalLimit) {
      campaign.globalRemaining += 1;
    }
    if (campaign.globalReservedCount > 0) {
      campaign.globalReservedCount -= 1;
    }
    campaign.webhookScopesEmitted.delete("global");

    if (segmentKey !== null) {
      const segment = campaign.segments.get(segmentKey);
      if (segment !== undefined) {
        if (segment.remaining < segment.limit) {
          segment.remaining += 1;
        }
        if (segment.reservedCount > 0) {
          segment.reservedCount -= 1;
        }
        campaign.webhookScopesEmitted.delete(`segment:${segmentKey}`);
      }
    }
  }

  private tryPromoteNextWaitlisted(
    campaign: MutableCampaign,
    nowIso: string
  ): { readonly entry: WaitlistEntry; readonly reservation: QuotaReservationRecord } | null {
    if (campaign.globalRemaining <= 0) {
      return null;
    }
    for (const entry of campaign.waitlist) {
      if (entry.status !== "waiting") {
        continue;
      }
      const segment = entry.segmentKey === null ? null : (campaign.segments.get(entry.segmentKey) ?? null);
      if (segment !== null && segment.remaining <= 0) {
        continue;
      }
      return this.promoteWaitlistEntry(campaign, entry, segment, nowIso);
    }
    return null;
  }

  private promoteWaitlistEntry(
    campaign: MutableCampaign,
    entry: MutableWaitlistEntry,
    segment: MutableSegmentState | null,
    nowIso: string
  ): { readonly entry: WaitlistEntry; readonly reservation: QuotaReservationRecord } {
    campaign.globalRemaining -= 1;
    campaign.globalReservedCount += 1;
    if (segment !== null) {
      segment.remaining -= 1;
      segment.reservedCount += 1;
    }

    entry.status = "promoted";
    entry.position = 0;
    entry.promotedAt = nowIso;

    const existingReservation = campaign.reservationsByKey.get(entry.submissionKey);
    let promotedReservation: MutableReservation;
    if (existingReservation !== undefined) {
      existingReservation.status = "reserved";
      existingReservation.waitlistPosition = null;
      existingReservation.redirectUrl = null;
      promotedReservation = existingReservation;
    } else {
      promotedReservation = {
        reservationId: this.nextId("res", `${campaign.campaignId}:${entry.submissionKey}`),
        campaignId: campaign.campaignId,
        tenantId: campaign.tenantId,
        submissionKey: entry.submissionKey,
        respondentId: entry.respondentId,
        segmentKey: entry.segmentKey,
        status: "reserved",
        waitlistPosition: null,
        redirectUrl: null,
        createdAt: nowIso,
        releasedAt: null,
      };
      campaign.reservationsByKey.set(entry.submissionKey, promotedReservation);
    }

    recomputeWaitlistPositions(campaign);
    return {
      entry: cloneWaitlistEntry(entry),
      reservation: cloneReservation(promotedReservation),
    };
  }
}
