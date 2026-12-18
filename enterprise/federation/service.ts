import {
  CLOUDEVENT_TYPE,
  CONTRACT_TIER,
  CONTRACT_VERSION,
  FEATURE_ID,
  MIN_K_ANONYMITY,
  R08_ENVELOPE_VERSION,
  STORAGE_MODEL,
} from "./types";
import type {
  CleanRoomListing,
  CleanRoomQueryResult,
  DegradedModeState,
  FederationActor,
  FederationCloudEvent,
  FederationErrorCode,
  FederationLinkRecord,
  FederationMarketplaceOverview,
  GrantFederationInput,
  PublishListingInput,
  QueryCleanRoomInput,
  R08EncryptedEnvelopeMetadata,
  RevokeFederationInput,
  SetDegradedModeInput,
} from "./types";

const FNV1A_PRIME = 0x01000193;
const FNV1A_OFFSET_PRIMARY = 0x811c9dc5;
const FNV1A_OFFSET_SECONDARY = 0x050c5d1f;
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 31_536_000;
const DEGRADED_MODE_ROLES: ReadonlySet<string> = new Set(["admin", "federation_admin", "operator"]);

export class FederationServiceError extends Error {
  readonly code: FederationErrorCode;
  readonly statusCode: number;

  constructor(code: FederationErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "FederationServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV1A_PRIME) >>> 0;
  }
  return hash >>> 0;
}

export function computeFnv1aToken(parts: readonly string[]): string {
  const canonical = parts.join("|");
  const primary = fnv1a32(canonical, FNV1A_OFFSET_PRIMARY).toString(16).padStart(8, "0");
  const secondary = fnv1a32(canonical, FNV1A_OFFSET_SECONDARY).toString(16).padStart(8, "0");
  return `fnv1a_${primary}${secondary}`;
}

export function buildR08Envelope(
  keyScope: string,
  payloadParts: readonly string[],
  timestamp: string
): R08EncryptedEnvelopeMetadata {
  const payloadDigest = computeFnv1aToken([R08_ENVELOPE_VERSION, keyScope, ...payloadParts]);
  const ivHint = computeFnv1aToken(["iv", keyScope, timestamp]).slice(6, 18);
  return {
    envelopeVersion: R08_ENVELOPE_VERSION,
    algorithm: "AES-256-GCM",
    keyId: `r08-kms-${keyScope}`,
    ivHint,
    payloadDigest,
    encryptedAt: timestamp,
  };
}

export class FederationMarketplaceService {
  private readonly listings = new Map<string, CleanRoomListing>();
  private readonly links = new Map<string, FederationLinkRecord>();
  private readonly events: FederationCloudEvent<unknown>[] = [];
  private readonly clock: () => Date;
  private sequence = 0;
  private degradedMode: DegradedModeState = {
    enabled: false,
    reason: null,
    updatedBy: null,
    updatedAt: null,
  };

  constructor(clock: () => Date = () => new Date()) {
    this.clock = clock;
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    const seq = String(this.sequence).padStart(4, "0");
    return `${prefix}_${seq}`;
  }

  private emitEvent<TData>(subject: string, data: TData, timestamp: string): FederationCloudEvent<TData> {
    const event: FederationCloudEvent<TData> = {
      specversion: "1.0",
      id: this.nextId("ce_f37"),
      source: `/meridian/r22/${FEATURE_ID.toLowerCase()}`,
      type: CLOUDEVENT_TYPE,
      time: timestamp,
      datacontenttype: "application/json",
      subject,
      data,
    };
    this.events.push(event);
    return event;
  }

  private resolveLinkStatus(link: FederationLinkRecord, nowMs: number): FederationLinkRecord {
    if (link.status !== "ACTIVE") {
      return link;
    }
    const expiresMs = Date.parse(link.expiresAt);
    if (expiresMs <= nowMs) {
      const expired: FederationLinkRecord = {
        ...link,
        status: "EXPIRED",
      };
      this.links.set(expired.linkId, expired);
      return expired;
    }
    return link;
  }

  getDegradedMode(): DegradedModeState {
    return this.degradedMode;
  }

  setDegradedMode(
    actor: FederationActor,
    input: SetDegradedModeInput
  ): {
    readonly state: DegradedModeState;
    readonly event: FederationCloudEvent<DegradedModeState>;
  } {
    const hasOperatorRole = actor.roles.some((role) => DEGRADED_MODE_ROLES.has(role.toLowerCase()));
    if (!hasOperatorRole) {
      throw new FederationServiceError(
        "FORBIDDEN",
        "Degraded mode toggle requires an admin, federation_admin, or operator role.",
        403
      );
    }

    const timestamp = this.nowIso();
    const nextState: DegradedModeState = {
      enabled: input.enabled,
      reason: input.reason ?? null,
      updatedBy: actor.actorId,
      updatedAt: timestamp,
    };
    this.degradedMode = nextState;

    const event = this.emitEvent(`degraded-mode/${actor.tenantId}`, nextState, timestamp);
    return { state: nextState, event };
  }

  publishListing(
    actor: FederationActor,
    input: PublishListingInput
  ): {
    readonly listing: CleanRoomListing;
    readonly event: FederationCloudEvent<CleanRoomListing>;
  } {
    if (input.ownerTenantId !== actor.tenantId) {
      throw new FederationServiceError("FORBIDDEN", "Cross-tenant listing publication is prohibited.", 403);
    }

    if (input.minK < MIN_K_ANONYMITY) {
      throw new FederationServiceError(
        "K_ANONYMITY_VIOLATION",
        `Clean-room listing requires minK >= ${String(MIN_K_ANONYMITY)}.`,
        400
      );
    }

    if (input.recordCount < input.minK) {
      throw new FederationServiceError(
        "K_ANONYMITY_VIOLATION",
        "Dataset recordCount must be greater than or equal to minK.",
        400
      );
    }

    if (!input.piiScrubbed || input.piiScrubProof.trim().length === 0) {
      throw new FederationServiceError(
        "PII_NOT_SCRUBBED",
        "Clean-room listing requires verified PII scrubbing and non-empty piiScrubProof.",
        400
      );
    }

    if (input.metrics.length === 0) {
      throw new FederationServiceError(
        "VALIDATION_ERROR",
        "Clean-room listing must include at least one aggregated benchmark metric.",
        400
      );
    }

    const violatingMetric = input.metrics.find((metric) => metric.cohortCount < input.minK);
    if (violatingMetric !== undefined) {
      throw new FederationServiceError(
        "K_ANONYMITY_VIOLATION",
        `Metric "${violatingMetric.metricKey}" cohortCount (${String(violatingMetric.cohortCount)}) is below minK (${String(input.minK)}).`,
        400
      );
    }

    const timestamp = this.nowIso();
    const listingId = this.nextId("lst");
    const sortedMetrics = input.metrics.toSorted((a, b) => a.metricKey.localeCompare(b.metricKey));
    const sortedScrubbedFields = input.scrubbedFields.toSorted((a, b) => a.localeCompare(b));

    const auditToken = computeFnv1aToken([
      FEATURE_ID,
      "publish_listing",
      listingId,
      actor.tenantId,
      input.title,
      String(input.minK),
      String(input.recordCount),
      input.piiScrubProof,
    ]);

    const envelope = buildR08Envelope(actor.tenantId, [listingId, input.domain, auditToken], timestamp);

    const listing: CleanRoomListing = {
      listingId,
      ownerTenantId: actor.tenantId,
      title: input.title,
      domain: input.domain,
      description: input.description,
      minK: input.minK,
      recordCount: input.recordCount,
      piiScrubbed: true,
      piiScrubProof: input.piiScrubProof,
      scrubbedFields: sortedScrubbedFields,
      metrics: sortedMetrics,
      envelope,
      auditToken,
      publishedBy: actor.actorId,
      publishedAt: timestamp,
      status: "ACTIVE",
    };

    this.listings.set(listing.listingId, listing);
    const event = this.emitEvent(`listing/${listing.listingId}`, listing, timestamp);

    return { listing, event };
  }

  grantFederation(
    actor: FederationActor,
    input: GrantFederationInput
  ): {
    readonly link: FederationLinkRecord;
    readonly event: FederationCloudEvent<FederationLinkRecord>;
  } {
    if (this.degradedMode.enabled) {
      throw new FederationServiceError(
        "DEGRADED_MODE_ACTIVE",
        "Degraded mode is active: new external federation handshakes are suspended while existing read-only snapshots remain available.",
        503
      );
    }

    const listing = this.listings.get(input.listingId);
    if (listing === undefined) {
      throw new FederationServiceError(
        "NOT_FOUND",
        `Clean-room listing "${input.listingId}" was not found.`,
        404
      );
    }

    if (listing.ownerTenantId !== actor.tenantId) {
      throw new FederationServiceError(
        "FORBIDDEN",
        "Only the listing owner tenant may grant federation access.",
        403
      );
    }

    if (input.consumerTenantId === listing.ownerTenantId) {
      throw new FederationServiceError(
        "VALIDATION_ERROR",
        "Bilateral federation grant requires a distinct external consumerTenantId.",
        400
      );
    }

    if (!input.providerConsent || !input.consumerConsent) {
      throw new FederationServiceError(
        "CONSENT_REQUIRED",
        "Bilateral federation handshake requires explicit providerConsent and consumerConsent.",
        400
      );
    }

    if (input.ttlSeconds < MIN_TTL_SECONDS || input.ttlSeconds > MAX_TTL_SECONDS) {
      throw new FederationServiceError(
        "VALIDATION_ERROR",
        `Federation grant ttlSeconds must be between ${String(MIN_TTL_SECONDS)} and ${String(MAX_TTL_SECONDS)}.`,
        400
      );
    }

    const now = this.clock();
    const grantedAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + input.ttlSeconds * 1000).toISOString();
    const linkId = this.nextId("fed");

    const auditToken = computeFnv1aToken([
      FEATURE_ID,
      STORAGE_MODEL,
      "grant_federation",
      linkId,
      listing.listingId,
      listing.ownerTenantId,
      input.consumerTenantId,
      expiresAt,
    ]);

    const envelope = buildR08Envelope(
      `${listing.ownerTenantId}-${input.consumerTenantId}`,
      [linkId, listing.listingId, auditToken],
      grantedAt
    );

    const link: FederationLinkRecord = {
      storageModel: STORAGE_MODEL,
      linkId,
      listingId: listing.listingId,
      providerTenantId: listing.ownerTenantId,
      consumerTenantId: input.consumerTenantId,
      providerConsent: true,
      consumerConsent: true,
      ttlSeconds: input.ttlSeconds,
      grantedBy: actor.actorId,
      grantedAt,
      expiresAt,
      revokedAt: null,
      revokedBy: null,
      revocationReason: null,
      status: "ACTIVE",
      envelope,
      auditToken,
    };

    this.links.set(link.linkId, link);
    const event = this.emitEvent(`link/${link.linkId}`, link, grantedAt);

    return { link, event };
  }

  queryCleanRoom(
    actor: FederationActor,
    input: QueryCleanRoomInput
  ): {
    readonly result: CleanRoomQueryResult;
    readonly event: FederationCloudEvent<CleanRoomQueryResult>;
  } {
    const listing = this.listings.get(input.listingId);
    if (listing === undefined) {
      throw new FederationServiceError(
        "NOT_FOUND",
        `Clean-room listing "${input.listingId}" was not found.`,
        404
      );
    }

    const now = this.clock();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    if (input.minK !== undefined && input.minK < MIN_K_ANONYMITY) {
      throw new FederationServiceError(
        "K_ANONYMITY_VIOLATION",
        `Query minK must be at least ${String(MIN_K_ANONYMITY)}.`,
        400
      );
    }

    const effectiveMinK = Math.max(listing.minK, input.minK ?? listing.minK);
    let verifiedLinkId: string | null = null;

    if (actor.tenantId !== listing.ownerTenantId) {
      let targetLink: FederationLinkRecord | undefined;

      if (input.linkId !== undefined) {
        targetLink = this.links.get(input.linkId);
        if (targetLink === undefined) {
          throw new FederationServiceError(
            "NOT_FOUND",
            `Federation link "${input.linkId}" was not found.`,
            404
          );
        }
        if (targetLink.consumerTenantId !== actor.tenantId || targetLink.listingId !== listing.listingId) {
          throw new FederationServiceError(
            "FORBIDDEN",
            "Cross-tenant access to another organization's federation link is prohibited.",
            403
          );
        }
      } else {
        targetLink = Array.from(this.links.values()).find(
          (candidate) =>
            candidate.listingId === listing.listingId && candidate.consumerTenantId === actor.tenantId
        );
        if (targetLink === undefined) {
          throw new FederationServiceError(
            "FORBIDDEN",
            "No active bilateral federation grant authorizes this tenant to query the clean-room listing.",
            403
          );
        }
      }

      const resolvedLink = this.resolveLinkStatus(targetLink, nowMs);
      if (resolvedLink.status === "REVOKED") {
        throw new FederationServiceError(
          "GRANT_REVOKED",
          `Federation link "${resolvedLink.linkId}" has been revoked.`,
          403
        );
      }
      if (resolvedLink.status === "EXPIRED") {
        throw new FederationServiceError(
          "GRANT_EXPIRED",
          `Federation link "${resolvedLink.linkId}" has expired.`,
          403
        );
      }
      verifiedLinkId = resolvedLink.linkId;
    }

    const requestedKeys =
      input.metricKeys !== undefined && input.metricKeys.length > 0 ? new Set(input.metricKeys) : null;

    const filteredMetrics = listing.metrics.filter((metric) =>
      requestedKeys === null ? true : requestedKeys.has(metric.metricKey)
    );

    const eligibleSnapshots = filteredMetrics
      .filter((metric) => metric.cohortCount >= effectiveMinK)
      .toSorted((a, b) => a.metricKey.localeCompare(b.metricKey));
    const suppressedCohorts = filteredMetrics.length - eligibleSnapshots.length;

    const queryId = this.nextId("qry");
    const auditToken = computeFnv1aToken([
      FEATURE_ID,
      "query_cleanroom",
      queryId,
      listing.listingId,
      verifiedLinkId ?? "owner",
      actor.tenantId,
      String(effectiveMinK),
    ]);

    const envelope = buildR08Envelope(actor.tenantId, [queryId, listing.listingId, auditToken], nowIso);

    const result: CleanRoomQueryResult = {
      queryId,
      listingId: listing.listingId,
      linkId: verifiedLinkId,
      requesterTenantId: actor.tenantId,
      minKEnforced: effectiveMinK,
      suppressedCohorts,
      snapshots: eligibleSnapshots,
      degradedSnapshotRead: this.degradedMode.enabled,
      envelope,
      auditToken,
      executedAt: nowIso,
    };

    const event = this.emitEvent(`query/${queryId}`, result, nowIso);
    return { result, event };
  }

  revokeFederation(
    actor: FederationActor,
    input: RevokeFederationInput
  ): {
    readonly link: FederationLinkRecord;
    readonly event: FederationCloudEvent<FederationLinkRecord>;
  } {
    const existing = this.links.get(input.linkId);
    if (existing === undefined) {
      throw new FederationServiceError("NOT_FOUND", `Federation link "${input.linkId}" was not found.`, 404);
    }

    const isParticipant =
      existing.providerTenantId === actor.tenantId || existing.consumerTenantId === actor.tenantId;
    if (!isParticipant) {
      throw new FederationServiceError(
        "FORBIDDEN",
        "Cross-tenant revocation of an unrelated federation link is prohibited.",
        403
      );
    }

    const timestamp = this.nowIso();
    const revocationReason = input.reason ?? "revoked_by_participant";
    const auditToken = computeFnv1aToken([
      FEATURE_ID,
      STORAGE_MODEL,
      "revoke_federation",
      existing.linkId,
      actor.tenantId,
      timestamp,
      revocationReason,
    ]);

    const revoked: FederationLinkRecord = {
      ...existing,
      status: "REVOKED",
      revokedAt: timestamp,
      revokedBy: actor.actorId,
      revocationReason,
      auditToken,
    };

    this.links.set(revoked.linkId, revoked);
    const event = this.emitEvent(`link/${revoked.linkId}`, revoked, timestamp);

    return { link: revoked, event };
  }

  getOverview(actor: FederationActor, requestedTenantId?: string): FederationMarketplaceOverview {
    if (requestedTenantId !== undefined && requestedTenantId !== actor.tenantId) {
      throw new FederationServiceError("FORBIDDEN", "Cross-tenant overview access is prohibited.", 403);
    }

    const nowMs = this.clock().getTime();
    const tenantLinks = Array.from(this.links.values())
      .map((link) => this.resolveLinkStatus(link, nowMs))
      .filter((link) => link.providerTenantId === actor.tenantId || link.consumerTenantId === actor.tenantId)
      .toSorted((a, b) => a.linkId.localeCompare(b.linkId));

    const visibleListings = Array.from(this.listings.values())
      .filter((listing) => listing.status === "ACTIVE")
      .toSorted((a, b) => a.listingId.localeCompare(b.listingId));

    const recentEvents = this.events.toSorted((a, b) => b.time.localeCompare(a.time));

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractVersion: CONTRACT_VERSION,
      storageModel: STORAGE_MODEL,
      tenantId: actor.tenantId,
      degradedMode: this.degradedMode,
      listings: visibleListings,
      federationLinks: tenantLinks,
      recentEvents,
    };
  }

  listEvents(): readonly FederationCloudEvent<unknown>[] {
    return this.events.toSorted((a, b) => a.id.localeCompare(b.id));
  }
}

export function createFederationMarketplaceService(clock?: () => Date): FederationMarketplaceService {
  return new FederationMarketplaceService(clock);
}

let sharedService = createFederationMarketplaceService();

export function getDefaultFederationService(): FederationMarketplaceService {
  return sharedService;
}

export function resetDefaultFederationService(clock?: () => Date): void {
  sharedService = createFederationMarketplaceService(clock);
}
