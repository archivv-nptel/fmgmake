import { describe, expect, it } from "vitest";
import {
  CLOUDEVENT_TYPE,
  FEATURE_ID,
  FederationServiceError,
  R08_ENVELOPE_VERSION,
  STORAGE_MODEL,
  computeFnv1aToken,
  createFederationMarketplaceService,
} from "./index";
import type { FederationActor, PublishListingInput } from "./index";

const providerActor: FederationActor = {
  actorId: "usr_provider_1",
  tenantId: "org_alpha",
  roles: ["admin"],
};

const consumerActor: FederationActor = {
  actorId: "usr_consumer_1",
  tenantId: "org_beta",
  roles: ["analyst"],
};

const outsiderActor: FederationActor = {
  actorId: "usr_outsider_1",
  tenantId: "org_gamma",
  roles: ["analyst"],
};

function makeValidListingInput(overrides: Partial<PublishListingInput> = {}): PublishListingInput {
  return {
    ownerTenantId: "org_alpha",
    title: "Q4 B2B Churn Benchmarks",
    domain: "saas-retention",
    description: "Anonymized cohort churn benchmarks across enterprise accounts.",
    minK: 5,
    recordCount: 250,
    piiScrubbed: true,
    piiScrubProof: "scrub-cert-2026-12-alpha",
    scrubbedFields: ["email", "phone", "account_name"],
    metrics: [
      {
        metricKey: "net_dollar_retention",
        cohortCount: 120,
        meanValue: 112.4,
        p50Value: 110.0,
        p95Value: 131.5,
      },
      {
        metricKey: "gross_churn_pct",
        cohortCount: 8,
        meanValue: 4.2,
        p50Value: 3.9,
        p95Value: 7.1,
      },
    ],
    ...overrides,
  };
}

describe("FederationMarketplaceService (R22-F37)", () => {
  it("publishes a clean-room listing with k-anonymity, PII scrubbing proof, R08 envelope, and CloudEvent", () => {
    const fixedNow = new Date("2026-12-18T00:00:00.000Z");
    const service = createFederationMarketplaceService(() => fixedNow);

    const { listing, event } = service.publishListing(providerActor, makeValidListingInput());

    expect(listing.ownerTenantId).toBe("org_alpha");
    expect(listing.minK).toBe(5);
    expect(listing.piiScrubbed).toBe(true);
    expect(listing.auditToken).toMatch(/^fnv1a_[0-9a-f]{16}$/);
    expect(listing.envelope.envelopeVersion).toBe(R08_ENVELOPE_VERSION);
    expect(listing.envelope.algorithm).toBe("AES-256-GCM");
    expect(listing.scrubbedFields).toEqual(["account_name", "email", "phone"]);
    expect(event.type).toBe(CLOUDEVENT_TYPE);
    expect(event.source).toBe(`/meridian/r22/${FEATURE_ID.toLowerCase()}`);
  });

  it("rejects clean-room listings that violate minK >= 5 or lack PII scrubbing verification", () => {
    const service = createFederationMarketplaceService();

    expect(() => service.publishListing(providerActor, makeValidListingInput({ minK: 4 }))).toThrow(
      FederationServiceError
    );

    expect(() =>
      service.publishListing(providerActor, makeValidListingInput({ piiScrubbed: false }))
    ).toThrow(FederationServiceError);

    expect(() =>
      service.publishListing(providerActor, makeValidListingInput({ piiScrubProof: "   " }))
    ).toThrow(FederationServiceError);
  });

  it("completes bilateral org grant handshake, permits clean-room query, and enforces instant revocation", () => {
    const fixedNow = new Date("2026-12-18T00:00:00.000Z");
    const service = createFederationMarketplaceService(() => fixedNow);

    const { listing } = service.publishListing(providerActor, makeValidListingInput());

    const { link } = service.grantFederation(providerActor, {
      listingId: listing.listingId,
      consumerTenantId: "org_beta",
      providerConsent: true,
      consumerConsent: true,
      ttlSeconds: 3600,
    });

    expect(link.storageModel).toBe(STORAGE_MODEL);
    expect(link.status).toBe("ACTIVE");
    expect(link.expiresAt).toBe("2026-12-18T01:00:00.000Z");

    const { result } = service.queryCleanRoom(consumerActor, {
      listingId: listing.listingId,
      linkId: link.linkId,
      minK: 10,
    });

    expect(result.minKEnforced).toBe(10);
    expect(result.suppressedCohorts).toBe(1);
    expect(result.snapshots).toHaveLength(1);
    expect(result.snapshots[0]?.metricKey).toBe("net_dollar_retention");

    const { link: revoked } = service.revokeFederation(providerActor, {
      linkId: link.linkId,
      reason: "contract_ended",
    });
    expect(revoked.status).toBe("REVOKED");
    expect(revoked.revocationReason).toBe("contract_ended");

    expect(() =>
      service.queryCleanRoom(consumerActor, {
        listingId: listing.listingId,
        linkId: link.linkId,
      })
    ).toThrow(FederationServiceError);
  });

  it("blocks clean-room queries once the bilateral federation grant TTL has expired", () => {
    let currentMs = Date.parse("2026-12-18T00:00:00.000Z");
    const service = createFederationMarketplaceService(() => new Date(currentMs));

    const { listing } = service.publishListing(providerActor, makeValidListingInput());
    const { link } = service.grantFederation(providerActor, {
      listingId: listing.listingId,
      consumerTenantId: "org_beta",
      providerConsent: true,
      consumerConsent: true,
      ttlSeconds: 120,
    });

    currentMs += 121_000;

    try {
      service.queryCleanRoom(consumerActor, {
        listingId: listing.listingId,
        linkId: link.linkId,
      });
      expect.unreachable("Expected expired grant error");
    } catch (error) {
      expect(error).toBeInstanceOf(FederationServiceError);
      if (error instanceof FederationServiceError) {
        expect(error.code).toBe("GRANT_EXPIRED");
        expect(error.statusCode).toBe(403);
      }
    }
  });

  it("enforces [SES-1] ReBAC tenant isolation against cross-tenant publish, grant, revoke, and overview", () => {
    const service = createFederationMarketplaceService();

    expect(() =>
      service.publishListing(outsiderActor, makeValidListingInput({ ownerTenantId: "org_alpha" }))
    ).toThrow(FederationServiceError);

    const { listing } = service.publishListing(providerActor, makeValidListingInput());

    expect(() =>
      service.grantFederation(outsiderActor, {
        listingId: listing.listingId,
        consumerTenantId: "org_beta",
        providerConsent: true,
        consumerConsent: true,
        ttlSeconds: 600,
      })
    ).toThrow(FederationServiceError);

    const { link } = service.grantFederation(providerActor, {
      listingId: listing.listingId,
      consumerTenantId: "org_beta",
      providerConsent: true,
      consumerConsent: true,
      ttlSeconds: 600,
    });

    expect(() => service.revokeFederation(outsiderActor, { linkId: link.linkId })).toThrow(
      FederationServiceError
    );

    expect(() => service.getOverview(consumerActor, "org_alpha")).toThrow(FederationServiceError);
  });

  it("enforces [SES-2] degraded mode by suspending new handshakes while preserving read-only snapshots", () => {
    const service = createFederationMarketplaceService();
    const { listing } = service.publishListing(providerActor, makeValidListingInput());
    const { link } = service.grantFederation(providerActor, {
      listingId: listing.listingId,
      consumerTenantId: "org_beta",
      providerConsent: true,
      consumerConsent: true,
      ttlSeconds: 3600,
    });

    const { state } = service.setDegradedMode(providerActor, {
      enabled: true,
      reason: "upstream_kms_latency_drill",
    });
    expect(state.enabled).toBe(true);

    try {
      service.grantFederation(providerActor, {
        listingId: listing.listingId,
        consumerTenantId: "org_gamma",
        providerConsent: true,
        consumerConsent: true,
        ttlSeconds: 3600,
      });
      expect.unreachable("Expected degraded mode 503 error");
    } catch (error) {
      expect(error).toBeInstanceOf(FederationServiceError);
      if (error instanceof FederationServiceError) {
        expect(error.code).toBe("DEGRADED_MODE_ACTIVE");
        expect(error.statusCode).toBe(503);
      }
    }

    const { result } = service.queryCleanRoom(consumerActor, {
      listingId: listing.listingId,
      linkId: link.linkId,
    });
    expect(result.degradedSnapshotRead).toBe(true);
    expect(result.snapshots).toHaveLength(2);
  });

  it("computes deterministic pure-TS FNV-1a audit tokens", () => {
    const tokenA = computeFnv1aToken(["R22-F37", "org_alpha", "lst_0001"]);
    const tokenB = computeFnv1aToken(["R22-F37", "org_alpha", "lst_0001"]);
    const tokenC = computeFnv1aToken(["R22-F37", "org_alpha", "lst_0002"]);

    expect(tokenA).toBe(tokenB);
    expect(tokenA).not.toBe(tokenC);
    expect(tokenA).toMatch(/^fnv1a_[0-9a-f]{16}$/);
  });
});
