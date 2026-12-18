export const FEATURE_ID = "R22-F37" as const;
export const CONTRACT_TIER = "Core-Unique" as const;
export const CONTRACT_VERSION = "internal.core.v1" as const;
export const STORAGE_MODEL = "fmgmake_ecosystem_federation_links_f37" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.cross_org_federated_sharing_data_marketplace.v1" as const;
export const MIN_K_ANONYMITY = 5 as const;
export const R08_ENVELOPE_VERSION = "R08-v1" as const;

export type FederationErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "K_ANONYMITY_VIOLATION"
  | "PII_NOT_SCRUBBED"
  | "CONSENT_REQUIRED"
  | "DEGRADED_MODE_ACTIVE"
  | "NOT_FOUND"
  | "GRANT_EXPIRED"
  | "GRANT_REVOKED";

export interface FederationActor {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface R08EncryptedEnvelopeMetadata {
  readonly envelopeVersion: typeof R08_ENVELOPE_VERSION;
  readonly algorithm: "AES-256-GCM";
  readonly keyId: string;
  readonly ivHint: string;
  readonly payloadDigest: string;
  readonly encryptedAt: string;
}

export interface FederationCloudEvent<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: TData;
}

export interface DatasetMetricSummary {
  readonly metricKey: string;
  readonly cohortCount: number;
  readonly meanValue: number;
  readonly p50Value: number;
  readonly p95Value: number;
}

export type ListingStatus = "ACTIVE" | "ARCHIVED";

export interface CleanRoomListing {
  readonly listingId: string;
  readonly ownerTenantId: string;
  readonly title: string;
  readonly domain: string;
  readonly description: string;
  readonly minK: number;
  readonly recordCount: number;
  readonly piiScrubbed: boolean;
  readonly piiScrubProof: string;
  readonly scrubbedFields: readonly string[];
  readonly metrics: readonly DatasetMetricSummary[];
  readonly envelope: R08EncryptedEnvelopeMetadata;
  readonly auditToken: string;
  readonly publishedBy: string;
  readonly publishedAt: string;
  readonly status: ListingStatus;
}

export type FederationLinkStatus = "ACTIVE" | "REVOKED" | "EXPIRED";

export interface FederationLinkRecord {
  readonly storageModel: typeof STORAGE_MODEL;
  readonly linkId: string;
  readonly listingId: string;
  readonly providerTenantId: string;
  readonly consumerTenantId: string;
  readonly providerConsent: boolean;
  readonly consumerConsent: boolean;
  readonly ttlSeconds: number;
  readonly grantedBy: string;
  readonly grantedAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly revokedBy: string | null;
  readonly revocationReason: string | null;
  readonly status: FederationLinkStatus;
  readonly envelope: R08EncryptedEnvelopeMetadata;
  readonly auditToken: string;
}

export interface CleanRoomQueryResult {
  readonly queryId: string;
  readonly listingId: string;
  readonly linkId: string | null;
  readonly requesterTenantId: string;
  readonly minKEnforced: number;
  readonly suppressedCohorts: number;
  readonly snapshots: readonly DatasetMetricSummary[];
  readonly degradedSnapshotRead: boolean;
  readonly envelope: R08EncryptedEnvelopeMetadata;
  readonly auditToken: string;
  readonly executedAt: string;
}

export interface DegradedModeState {
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly updatedBy: string | null;
  readonly updatedAt: string | null;
}

export interface PublishListingInput {
  readonly ownerTenantId: string;
  readonly title: string;
  readonly domain: string;
  readonly description: string;
  readonly minK: number;
  readonly recordCount: number;
  readonly piiScrubbed: boolean;
  readonly piiScrubProof: string;
  readonly scrubbedFields: readonly string[];
  readonly metrics: readonly DatasetMetricSummary[];
}

export interface GrantFederationInput {
  readonly listingId: string;
  readonly consumerTenantId: string;
  readonly providerConsent: boolean;
  readonly consumerConsent: boolean;
  readonly ttlSeconds: number;
}

export interface QueryCleanRoomInput {
  readonly listingId: string;
  readonly linkId?: string;
  readonly minK?: number;
  readonly metricKeys?: readonly string[];
}

export interface RevokeFederationInput {
  readonly linkId: string;
  readonly reason?: string;
}

export interface SetDegradedModeInput {
  readonly enabled: boolean;
  readonly reason?: string;
}

export interface FederationMarketplaceOverview {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractVersion: typeof CONTRACT_VERSION;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly degradedMode: DegradedModeState;
  readonly listings: readonly CleanRoomListing[];
  readonly federationLinks: readonly FederationLinkRecord[];
  readonly recentEvents: readonly FederationCloudEvent<unknown>[];
}
