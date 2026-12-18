import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultFederationService } from "../../../../../../../enterprise/federation";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/cross-org-federated-sharing-data-marketplace";

function authHeaders(actorId: string, tenantId: string, roles = "admin"): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

function buildListingPayload(ownerTenantId = "org_alpha") {
  return {
    action: "publish_listing",
    ownerTenantId,
    title: "Enterprise FinOps Benchmarks",
    domain: "finops",
    description: "Anonymized cloud spend efficiency ratios.",
    minK: 5,
    recordCount: 180,
    piiScrubbed: true,
    piiScrubProof: "pii-audit-2026-q4",
    scrubbedFields: ["billing_email", "account_id"],
    metrics: [
      {
        metricKey: "unit_compute_cost",
        cohortCount: 45,
        meanValue: 0.42,
        p50Value: 0.39,
        p95Value: 0.68,
      },
    ],
  };
}

describe("R22-F37 Cross-Org Federated Sharing & Data Marketplace API", () => {
  beforeEach(() => {
    resetDefaultFederationService();
  });

  test("returns 401 when required ReBAC auth headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildListingPayload()),
      })
    );
    expect(postRes.status).toBe(401);

    const delRes = DELETE(new Request(`${BASE_URL}?linkId=fed_0001`, { method: "DELETE" }));
    expect(delRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const idorGet = GET(
      new Request(`${BASE_URL}?tenantId=org_alpha`, {
        method: "GET",
        headers: authHeaders("usr_beta", "org_beta", "analyst"),
      })
    );
    expect(idorGet.status).toBe(403);

    const idorPublish = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_beta", "org_beta", "admin"),
        body: JSON.stringify(buildListingPayload("org_alpha")),
      })
    );
    expect(idorPublish.status).toBe(403);

    const publishRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha", "admin"),
        body: JSON.stringify(buildListingPayload("org_alpha")),
      })
    );
    expect(publishRes.status).toBe(201);
    const published = (await publishRes.json()) as {
      listing: { listingId: string };
    };

    const grantRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha", "admin"),
        body: JSON.stringify({
          action: "grant_federation",
          listingId: published.listing.listingId,
          consumerTenantId: "org_beta",
          providerConsent: true,
          consumerConsent: true,
          ttlSeconds: 3600,
        }),
      })
    );
    expect(grantRes.status).toBe(201);
    const granted = (await grantRes.json()) as { link: { linkId: string } };

    const idorDelete = DELETE(
      new Request(`${BASE_URL}?linkId=${granted.link.linkId}`, {
        method: "DELETE",
        headers: authHeaders("usr_gamma", "org_gamma", "admin"),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 on Zod validation failures, invalid JSON, and missing DELETE linkId", async () => {
    const badJson = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: "{not-json",
      })
    );
    expect(badJson.status).toBe(400);

    const lowK = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: JSON.stringify({
          ...buildListingPayload("org_alpha"),
          minK: 3,
        }),
      })
    );
    expect(lowK.status).toBe(400);

    const missingLinkId = DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("usr_alpha", "org_alpha"),
      })
    );
    expect(missingLinkId.status).toBe(400);
  });

  test("supports full clean-room k-anonymity lifecycle and instant grant revocation", async () => {
    const publishRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: JSON.stringify(buildListingPayload("org_alpha")),
      })
    );
    expect(publishRes.status).toBe(201);
    const { listing } = (await publishRes.json()) as {
      listing: { listingId: string; auditToken: string };
    };
    expect(listing.auditToken).toMatch(/^fnv1a_[0-9a-f]{16}$/);

    const grantRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: JSON.stringify({
          action: "grant_federation",
          listingId: listing.listingId,
          consumerTenantId: "org_beta",
          providerConsent: true,
          consumerConsent: true,
          ttlSeconds: 1800,
        }),
      })
    );
    expect(grantRes.status).toBe(201);
    const { link } = (await grantRes.json()) as {
      link: { linkId: string; status: string };
    };
    expect(link.status).toBe("ACTIVE");

    const queryRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_beta", "org_beta", "analyst"),
        body: JSON.stringify({
          action: "query_cleanroom",
          listingId: listing.listingId,
          linkId: link.linkId,
        }),
      })
    );
    expect(queryRes.status).toBe(200);
    const { result } = (await queryRes.json()) as {
      result: { snapshots: unknown[]; minKEnforced: number };
    };
    expect(result.minKEnforced).toBe(5);
    expect(result.snapshots).toHaveLength(1);

    const revokeRes = DELETE(
      new Request(`${BASE_URL}?linkId=${link.linkId}&reason=audit_close`, {
        method: "DELETE",
        headers: authHeaders("usr_alpha", "org_alpha"),
      })
    );
    expect(revokeRes.status).toBe(200);

    const postRevokeQuery = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_beta", "org_beta", "analyst"),
        body: JSON.stringify({
          action: "query_cleanroom",
          listingId: listing.listingId,
          linkId: link.linkId,
        }),
      })
    );
    expect(postRevokeQuery.status).toBe(403);
  });

  test("executes [SES-2] degraded fallback drill suspending new handshakes while preserving read-only snapshots", async () => {
    const publishRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: JSON.stringify(buildListingPayload("org_alpha")),
      })
    );
    const { listing } = (await publishRes.json()) as {
      listing: { listingId: string };
    };

    const grantRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: JSON.stringify({
          action: "grant_federation",
          listingId: listing.listingId,
          consumerTenantId: "org_beta",
          providerConsent: true,
          consumerConsent: true,
          ttlSeconds: 3600,
        }),
      })
    );
    const { link } = (await grantRes.json()) as { link: { linkId: string } };

    const degradeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha", "operator"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "ses2_failover_drill",
        }),
      })
    );
    expect(degradeRes.status).toBe(200);

    const blockedGrant = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_alpha", "org_alpha"),
        body: JSON.stringify({
          action: "grant_federation",
          listingId: listing.listingId,
          consumerTenantId: "org_gamma",
          providerConsent: true,
          consumerConsent: true,
          ttlSeconds: 3600,
        }),
      })
    );
    expect(blockedGrant.status).toBe(503);

    const readOverview = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("usr_beta", "org_beta", "analyst"),
      })
    );
    expect(readOverview.status).toBe(200);
    const overview = (await readOverview.json()) as {
      degradedMode: { enabled: boolean };
      federationLinks: unknown[];
    };
    expect(overview.degradedMode.enabled).toBe(true);
    expect(overview.federationLinks).toHaveLength(1);

    const snapshotQuery = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("usr_beta", "org_beta", "analyst"),
        body: JSON.stringify({
          action: "query_cleanroom",
          listingId: listing.listingId,
          linkId: link.linkId,
        }),
      })
    );
    expect(snapshotQuery.status).toBe(200);
    const snapshotBody = (await snapshotQuery.json()) as {
      result: { degradedSnapshotRead: boolean; snapshots: unknown[] };
    };
    expect(snapshotBody.result.degradedSnapshotRead).toBe(true);
    expect(snapshotBody.result.snapshots).toHaveLength(1);
  });
});
