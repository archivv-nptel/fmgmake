import { describe, expect, test } from "vitest";
import {
  AgencySubOrgConsoleService,
  ConflictError,
  CrossTenantAccessError,
  ForbiddenError,
  ValidationError,
  fnv1a64Hex,
  fnv1aHex,
} from "./index";

describe("AgencySubOrgConsoleService (R22-F69)", () => {
  test("creates client sub-orgs with white-label branding, updates branding, and enforces domain uniqueness", () => {
    const service = new AgencySubOrgConsoleService();
    const subOrg = service.createSubOrg("agency-alpha", {
      clientName: "Acme Retail",
      branding: {
        brandName: "Acme CX Portal",
        logoUrl: "https://cdn.acme.example/logo.svg",
        primaryColor: "#1a73e8",
        customDomain: "cx.acme.example",
      },
    });

    expect(subOrg.agencyTenantId).toBe("agency-alpha");
    expect(subOrg.slug).toBe("acme-retail");
    expect(subOrg.branding.primaryColor).toBe("#1A73E8");
    expect(subOrg.branding.customDomain).toBe("cx.acme.example");

    const updated = service.updateSubOrgBranding("agency-alpha", subOrg.subOrgId, {
      brandName: "Acme Experience Hub",
      primaryColor: "#0f9d58",
    });
    expect(updated.branding.brandName).toBe("Acme Experience Hub");
    expect(updated.branding.primaryColor).toBe("#0F9D58");
    expect(updated.branding.customDomain).toBe("cx.acme.example");

    expect(() =>
      service.createSubOrg("agency-beta", {
        clientName: "Duplicate Domain Co",
        branding: {
          brandName: "Dup",
          logoUrl: "https://cdn.dup.example/logo.png",
          primaryColor: "#112233",
          customDomain: "cx.acme.example",
        },
      })
    ).toThrow(ConflictError);

    expect(() =>
      service.updateSubOrgBranding("agency-alpha", subOrg.subOrgId, {
        primaryColor: "not-a-hex",
      })
    ).toThrow(ValidationError);
  });

  test("manages R22 delegated admin grants scoped per sub-org and supports revocation", () => {
    const service = new AgencySubOrgConsoleService();
    const orgA = service.createSubOrg("agency-alpha", {
      clientName: "Client A",
      branding: {
        brandName: "Client A CX",
        logoUrl: "https://cdn.clienta.example/logo.png",
        primaryColor: "#223344",
        customDomain: "cx.clienta.example",
      },
    });
    const orgB = service.createSubOrg("agency-alpha", {
      clientName: "Client B",
      branding: {
        brandName: "Client B CX",
        logoUrl: "https://cdn.clientb.example/logo.png",
        primaryColor: "#334455",
        customDomain: "cx.clientb.example",
      },
    });

    const grantA = service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: orgA.subOrgId,
      principalId: "admin@agency.example",
      role: "suborg_admin",
      grantedBy: "owner@agency.example",
    });
    const grantB = service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: orgB.subOrgId,
      principalId: "billing@agency.example",
      role: "suborg_billing_viewer",
      grantedBy: "owner@agency.example",
    });

    expect(grantA.scopes).toContain("context:switch");
    expect(grantB.scopes).toEqual(["billing:read"]);
    expect(service.listDelegatedGrants("agency-alpha", { subOrgId: orgA.subOrgId })).toHaveLength(1);

    const revoked = service.revokeDelegatedAdmin("agency-alpha", grantA.grantId);
    expect(revoked.status).toBe("revoked");
    expect(revoked.revokedAt).not.toBeNull();
  });

  test("issues audited 1-click context tokens and enforces strict RLS isolation between sub-orgs and agencies", () => {
    const service = new AgencySubOrgConsoleService();
    const orgA = service.createSubOrg("agency-alpha", {
      clientName: "Northwind",
      branding: {
        brandName: "Northwind CX",
        logoUrl: "https://cdn.northwind.example/logo.png",
        primaryColor: "#114477",
        customDomain: "cx.northwind.example",
      },
    });
    const orgB = service.createSubOrg("agency-alpha", {
      clientName: "Contoso",
      branding: {
        brandName: "Contoso CX",
        logoUrl: "https://cdn.contoso.example/logo.png",
        primaryColor: "#774411",
        customDomain: "cx.contoso.example",
      },
    });

    service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: orgA.subOrgId,
      principalId: "lead@agency.example",
      role: "suborg_owner",
      grantedBy: "root@agency.example",
    });

    const ctxToken = service.switchClientContext("agency-alpha", {
      subOrgId: orgA.subOrgId,
      principalId: "lead@agency.example",
      reason: "Investigate Q4 NPS dip",
      ttlSeconds: 600,
    });

    expect(ctxToken.token.startsWith("agctx.")).toBe(true);
    expect(ctxToken.rlsPolicyKey).toBe(`rls:agency-alpha:${orgA.subOrgId}`);

    const validResult = service.verifyContextAccess("agency-alpha", {
      token: ctxToken.token,
      requestedSubOrgId: orgA.subOrgId,
      requiredScope: "responses:read",
    });
    expect(validResult.allowed).toBe(true);
    expect(validResult.rlsPolicyKey).toBe(ctxToken.rlsPolicyKey);

    const crossSubOrg = service.verifyContextAccess("agency-alpha", {
      token: ctxToken.token,
      requestedSubOrgId: orgB.subOrgId,
    });
    expect(crossSubOrg.allowed).toBe(false);
    expect(crossSubOrg.reason).toContain("Cross-sub-organization RLS isolation violation");

    const crossAgency = service.verifyContextAccess("agency-beta", {
      token: ctxToken.token,
      requestedSubOrgId: orgA.subOrgId,
    });
    expect(crossAgency.allowed).toBe(false);
    expect(crossAgency.reason).toContain("Cross-agency");

    const audit = service.listContextAuditLog("agency-alpha", { subOrgId: orgA.subOrgId });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.outcome).toBe("allowed");
  });

  test("denies context switching without context:switch scope or on suspended sub-orgs and logs denied attempts", () => {
    const service = new AgencySubOrgConsoleService();
    const org = service.createSubOrg("agency-alpha", {
      clientName: "Globex",
      branding: {
        brandName: "Globex CX",
        logoUrl: "https://cdn.globex.example/logo.png",
        primaryColor: "#445566",
        customDomain: "cx.globex.example",
      },
    });

    service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: org.subOrgId,
      principalId: "finance@agency.example",
      role: "suborg_billing_viewer",
      grantedBy: "root@agency.example",
    });

    expect(() =>
      service.switchClientContext("agency-alpha", {
        subOrgId: org.subOrgId,
        principalId: "finance@agency.example",
        reason: "Attempt unauthorized switch",
      })
    ).toThrow(ForbiddenError);

    service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: org.subOrgId,
      principalId: "ops@agency.example",
      role: "suborg_admin",
      grantedBy: "root@agency.example",
    });
    service.updateSubOrgStatus("agency-alpha", org.subOrgId, "suspended");

    expect(() =>
      service.switchClientContext("agency-alpha", {
        subOrgId: org.subOrgId,
        principalId: "ops@agency.example",
        reason: "Suspended client check",
      })
    ).toThrow(ForbiddenError);

    const audit = service.listContextAuditLog("agency-alpha");
    expect(audit).toHaveLength(2);
    expect(audit.every((entry) => entry.outcome === "denied")).toBe(true);
  });

  test("enforces strict cross-tenant boundaries across sub-orgs, grants, and token revocation", () => {
    const service = new AgencySubOrgConsoleService();
    const org = service.createSubOrg("agency-alpha", {
      clientName: "Initech",
      branding: {
        brandName: "Initech CX",
        logoUrl: "https://cdn.initech.example/logo.png",
        primaryColor: "#556677",
        customDomain: "cx.initech.example",
      },
    });
    const grant = service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: org.subOrgId,
      principalId: "admin@alpha.example",
      role: "suborg_owner",
      grantedBy: "root@alpha.example",
    });
    const token = service.switchClientContext("agency-alpha", {
      subOrgId: org.subOrgId,
      principalId: "admin@alpha.example",
      reason: "Routine audit",
    });

    expect(() => service.getSubOrg("agency-beta", org.subOrgId)).toThrow(CrossTenantAccessError);
    expect(() => service.revokeDelegatedAdmin("agency-beta", grant.grantId)).toThrow(CrossTenantAccessError);
    expect(() => service.revokeContextToken("agency-beta", token.tokenId)).toThrow(CrossTenantAccessError);

    const revoked = service.revokeContextToken("agency-alpha", token.tokenId);
    expect(revoked.revoked).toBe(true);
    const verified = service.verifyContextAccess("agency-alpha", {
      token: token.token,
      requestedSubOrgId: org.subOrgId,
    });
    expect(verified.allowed).toBe(false);
    expect(verified.reason).toContain("revoked");
  });

  test("computes R20 billing rollup across client sub-orgs sorted by response volume", () => {
    const service = new AgencySubOrgConsoleService();
    const orgOne = service.createSubOrg("agency-alpha", {
      clientName: "Small Co",
      branding: {
        brandName: "Small CX",
        logoUrl: "https://cdn.small.example/logo.png",
        primaryColor: "#111111",
        customDomain: "cx.small.example",
      },
      r20Usage: {
        seatsAllocated: 10,
        seatsUsed: 6,
        monthlyResponseVolume: 4000,
        monthlyResponseLimit: 10000,
        planTier: "starter",
        monthlyRateCents: 19900,
      },
    });
    const orgTwo = service.createSubOrg("agency-alpha", {
      clientName: "Enterprise Co",
      branding: {
        brandName: "Enterprise CX",
        logoUrl: "https://cdn.enterprise.example/logo.png",
        primaryColor: "#222222",
        customDomain: "cx.enterprise.example",
      },
      r20Usage: {
        seatsAllocated: 40,
        seatsUsed: 34,
        monthlyResponseVolume: 36000,
        monthlyResponseLimit: 50000,
        planTier: "enterprise",
        monthlyRateCents: 149900,
      },
    });

    service.updateSubOrgUsage("agency-alpha", orgOne.subOrgId, {
      monthlyResponseVolume: 5000,
    });

    const rollup = service.getBillingRollup("agency-alpha");
    expect(rollup.totalSubOrgs).toBe(2);
    expect(rollup.activeSubOrgs).toBe(2);
    expect(rollup.totalSeatsAllocated).toBe(50);
    expect(rollup.totalSeatsUsed).toBe(40);
    expect(rollup.seatUtilizationPct).toBe(80);
    expect(rollup.totalResponseVolume).toBe(41000);
    expect(rollup.totalResponseLimit).toBe(60000);
    expect(rollup.totalMonthlyRateCents).toBe(169800);
    expect(rollup.subOrgBreakdown[0]?.subOrgId).toBe(orgTwo.subOrgId);
    expect(rollup.subOrgBreakdown[1]?.subOrgId).toBe(orgOne.subOrgId);
  });

  test("expires context tokens deterministically and produces stable FNV-1a hashes", () => {
    let currentMs = Date.parse("2026-12-18T10:00:00.000Z");
    const service = new AgencySubOrgConsoleService({
      now: () => new Date(currentMs),
    });

    const org = service.createSubOrg("agency-alpha", {
      clientName: "Clockworks",
      branding: {
        brandName: "Clockworks CX",
        logoUrl: "https://cdn.clockworks.example/logo.png",
        primaryColor: "#abcdef",
        customDomain: "cx.clockworks.example",
      },
    });
    service.grantDelegatedAdmin("agency-alpha", {
      subOrgId: org.subOrgId,
      principalId: "admin@clockworks.example",
      role: "suborg_admin",
      grantedBy: "root@agency.example",
    });

    const token = service.switchClientContext("agency-alpha", {
      subOrgId: org.subOrgId,
      principalId: "admin@clockworks.example",
      reason: "Time-boxed support",
      ttlSeconds: 120,
    });

    currentMs += 121 * 1000;
    const afterExpiry = service.verifyContextAccess("agency-alpha", {
      token: token.token,
      requestedSubOrgId: org.subOrgId,
    });
    expect(afterExpiry.allowed).toBe(false);
    expect(afterExpiry.reason).toContain("expired");

    const overview = service.getConsoleOverview("agency-alpha");
    expect(overview.activeGrantCount).toBe(1);
    expect(overview.recentAuditCount).toBe(1);

    const hashes = Array.from({ length: 3 }, () => fnv1a64Hex("r22-f69-deterministic"));
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[1]).toBe(hashes[2]);
    expect(fnv1aHex("abc")).toHaveLength(8);
  });
});
