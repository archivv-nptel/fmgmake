import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultAgencySubOrgConsoleService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.test/api/v2/fmgmake/white-label-agency-sub-org-console";

function makeGetRequest(query: string, tenantId?: string): Request {
  const headers = new Headers();
  if (tenantId !== undefined) {
    headers.set("x-tenant-id", tenantId);
  }
  return new Request(`${BASE_URL}${query}`, { method: "GET", headers });
}

function makePostRequest(body: unknown, tenantId?: string): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (tenantId !== undefined) {
    headers.set("x-tenant-id", tenantId);
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("white-label-agency-sub-org-console route (R22-F69)", () => {
  beforeEach(() => {
    resetDefaultAgencySubOrgConsoleService();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(makeGetRequest(""));
    expect(getRes.status).toBe(401);

    const postRes = await POST(makePostRequest({ action: "create_suborg" }));
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant agencyTenantId mismatch and cross-tenant sub-org mutation", async () => {
    const queryMismatch = await GET(makeGetRequest("?agencyTenantId=agency-beta", "agency-alpha"));
    expect(queryMismatch.status).toBe(403);

    const bodyMismatch = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          agencyTenantId: "agency-beta",
          clientName: "Leak Test",
        },
        "agency-alpha"
      )
    );
    expect(bodyMismatch.status).toBe(403);

    const createdRes = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Alpha Client",
          branding: {
            brandName: "Alpha Client CX",
            logoUrl: "https://cdn.alpha.example/logo.svg",
            primaryColor: "#112233",
            customDomain: "cx.alpha-client.example",
          },
        },
        "agency-alpha"
      )
    );
    expect(createdRes.status).toBe(201);
    const createdBody: { subOrg: { subOrgId: string } } = await createdRes.json();

    const crossMutate = await POST(
      makePostRequest(
        {
          action: "update_branding",
          subOrgId: createdBody.subOrg.subOrgId,
          branding: { brandName: "Hijacked" },
        },
        "agency-beta"
      )
    );
    expect(crossMutate.status).toBe(403);
  });

  test("creates sub-org, updates white-label branding, and lists sub-orgs via GET", async () => {
    const createRes = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Aurora Health",
          branding: {
            brandName: "Aurora CX",
            logoUrl: "https://cdn.aurora.example/logo.png",
            primaryColor: "#2b6cb0",
            customDomain: "cx.aurora.example",
          },
        },
        "agency-one"
      )
    );
    expect(createRes.status).toBe(201);
    const created: { subOrg: { subOrgId: string } } = await createRes.json();

    const updateRes = await POST(
      makePostRequest(
        {
          action: "update_branding",
          subOrgId: created.subOrg.subOrgId,
          branding: {
            brandName: "Aurora Patient Voice",
            primaryColor: "#319795",
          },
        },
        "agency-one"
      )
    );
    expect(updateRes.status).toBe(200);

    const listRes = await GET(makeGetRequest("?view=suborgs", "agency-one"));
    expect(listRes.status).toBe(200);
    const listBody: { subOrgs: Array<{ branding: { brandName: string; primaryColor: string } }> } =
      await listRes.json();
    expect(listBody.subOrgs).toHaveLength(1);
    expect(listBody.subOrgs[0]?.branding.brandName).toBe("Aurora Patient Voice");
    expect(listBody.subOrgs[0]?.branding.primaryColor).toBe("#319795");
  });

  test("handles delegated admin grants, 1-click context switch, and strict sub-org RLS verification", async () => {
    const createA = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Client Alpha",
          branding: {
            brandName: "Alpha CX",
            logoUrl: "https://cdn.a.example/logo.png",
            primaryColor: "#101010",
            customDomain: "cx.client-alpha.example",
          },
        },
        "agency-one"
      )
    );
    const createB = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Client Beta",
          branding: {
            brandName: "Beta CX",
            logoUrl: "https://cdn.b.example/logo.png",
            primaryColor: "#202020",
            customDomain: "cx.client-beta.example",
          },
        },
        "agency-one"
      )
    );
    const bodyA: { subOrg: { subOrgId: string } } = await createA.json();
    const bodyB: { subOrg: { subOrgId: string } } = await createB.json();

    const grantRes = await POST(
      makePostRequest(
        {
          action: "grant_admin",
          subOrgId: bodyA.subOrg.subOrgId,
          principalId: "consultant@agency-one.example",
          role: "suborg_admin",
          grantedBy: "director@agency-one.example",
        },
        "agency-one"
      )
    );
    expect(grantRes.status).toBe(201);

    const switchRes = await POST(
      makePostRequest(
        {
          action: "switch_context",
          subOrgId: bodyA.subOrg.subOrgId,
          principalId: "consultant@agency-one.example",
          reason: "Configure Q1 survey branding",
        },
        "agency-one"
      )
    );
    expect(switchRes.status).toBe(201);
    const switchBody: { contextToken: { token: string; tokenId: string } } = await switchRes.json();

    const verifyOk = await POST(
      makePostRequest(
        {
          action: "verify_context",
          token: switchBody.contextToken.token,
          requestedSubOrgId: bodyA.subOrg.subOrgId,
          requiredScope: "branding:write",
        },
        "agency-one"
      )
    );
    expect(verifyOk.status).toBe(200);
    const okData: { verification: { allowed: boolean } } = await verifyOk.json();
    expect(okData.verification.allowed).toBe(true);

    const verifyCrossSubOrg = await POST(
      makePostRequest(
        {
          action: "verify_context",
          token: switchBody.contextToken.token,
          requestedSubOrgId: bodyB.subOrg.subOrgId,
        },
        "agency-one"
      )
    );
    expect(verifyCrossSubOrg.status).toBe(200);
    const deniedData: { verification: { allowed: boolean; reason: string } } = await verifyCrossSubOrg.json();
    expect(deniedData.verification.allowed).toBe(false);
    expect(deniedData.verification.reason).toContain("RLS");
  });

  test("revokes grants and context tokens and exposes audited switch history", async () => {
    const createRes = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Zenith Corp",
          branding: {
            brandName: "Zenith CX",
            logoUrl: "https://cdn.zenith.example/logo.png",
            primaryColor: "#334455",
            customDomain: "cx.zenith.example",
          },
        },
        "agency-one"
      )
    );
    const created: { subOrg: { subOrgId: string } } = await createRes.json();

    const grantRes = await POST(
      makePostRequest(
        {
          action: "grant_admin",
          subOrgId: created.subOrg.subOrgId,
          principalId: "ops@agency-one.example",
          role: "suborg_owner",
          grantedBy: "root@agency-one.example",
        },
        "agency-one"
      )
    );
    const grantBody: { grant: { grantId: string } } = await grantRes.json();

    const switchRes = await POST(
      makePostRequest(
        {
          action: "switch_context",
          subOrgId: created.subOrg.subOrgId,
          principalId: "ops@agency-one.example",
          reason: "Escalation triage",
        },
        "agency-one"
      )
    );
    const switchBody: { contextToken: { tokenId: string; token: string } } = await switchRes.json();

    const revokeTokenRes = await POST(
      makePostRequest({ action: "revoke_context", tokenId: switchBody.contextToken.tokenId }, "agency-one")
    );
    expect(revokeTokenRes.status).toBe(200);

    const revokeGrantRes = await POST(
      makePostRequest({ action: "revoke_grant", grantId: grantBody.grant.grantId }, "agency-one")
    );
    expect(revokeGrantRes.status).toBe(200);

    const auditRes = await GET(makeGetRequest("?view=audit", "agency-one"));
    expect(auditRes.status).toBe(200);
    const auditBody: { auditLog: Array<{ outcome: string }> } = await auditRes.json();
    expect(auditBody.auditLog).toHaveLength(1);
    expect(auditBody.auditLog[0]?.outcome).toBe("allowed");
  });

  test("returns R20 billing rollup and overview aggregations across sub-orgs", async () => {
    const subOrgRes = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Metro Retail",
          branding: {
            brandName: "Metro CX",
            logoUrl: "https://cdn.metro.example/logo.png",
            primaryColor: "#445566",
            customDomain: "cx.metro.example",
          },
          r20Usage: {
            seatsAllocated: 20,
            seatsUsed: 15,
            monthlyResponseVolume: 12000,
            monthlyResponseLimit: 25000,
            planTier: "growth",
            monthlyRateCents: 49900,
          },
        },
        "agency-billing"
      )
    );
    const subOrgBody: { subOrg: { subOrgId: string } } = await subOrgRes.json();

    const usageRes = await POST(
      makePostRequest(
        {
          action: "update_usage",
          subOrgId: subOrgBody.subOrg.subOrgId,
          r20Usage: {
            seatsUsed: 18,
            monthlyResponseVolume: 15000,
          },
        },
        "agency-billing"
      )
    );
    expect(usageRes.status).toBe(200);

    const billingRes = await GET(makeGetRequest("?view=billing", "agency-billing"));
    expect(billingRes.status).toBe(200);
    const billingBody: {
      billingRollup: { totalSeatsUsed: number; totalResponseVolume: number; seatUtilizationPct: number };
    } = await billingRes.json();
    expect(billingBody.billingRollup.totalSeatsUsed).toBe(18);
    expect(billingBody.billingRollup.totalResponseVolume).toBe(15000);
    expect(billingBody.billingRollup.seatUtilizationPct).toBe(90);

    const overviewRes = await GET(makeGetRequest("", "agency-billing"));
    expect(overviewRes.status).toBe(200);
  });

  test("returns 400 for invalid JSON, unknown actions, unknown views, and invalid branding", async () => {
    const invalidJsonReq = new Request(BASE_URL, {
      method: "POST",
      headers: { "x-tenant-id": "agency-one", "content-type": "application/json" },
      body: "{not-valid-json",
    });
    expect((await POST(invalidJsonReq)).status).toBe(400);

    const badAction = await POST(makePostRequest({ action: "does_not_exist" }, "agency-one"));
    expect(badAction.status).toBe(400);

    const badView = await GET(makeGetRequest("?view=unknown", "agency-one"));
    expect(badView.status).toBe(400);

    const badBranding = await POST(
      makePostRequest(
        {
          action: "create_suborg",
          clientName: "Bad Brand",
          branding: {
            brandName: "Bad",
            logoUrl: "http://insecure.example/logo.png",
            primaryColor: "#112233",
            customDomain: "cx.bad.example",
          },
        },
        "agency-one"
      )
    );
    expect(badBranding.status).toBe(400);
  });
});
