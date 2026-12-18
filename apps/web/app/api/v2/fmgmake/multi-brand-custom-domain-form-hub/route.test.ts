import { describe, expect, test } from "vitest";
import {
  DEFAULT_CNAME_TARGET,
  createCustomDomainHubService,
} from "../../../../../../../core/custom-domain-hub";
import { handleGet, handlePost } from "./handlers";

const BASE_URL = "https://api.example.com/api/v2/fmgmake/multi-brand-custom-domain-form-hub";

describe("multi-brand-custom-domain-form-hub route handlers", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const service = createCustomDomainHubService();

    const getRes = await handleGet(new Request(BASE_URL, { method: "GET" }), service);
    expect(getRes.status).toBe(401);

    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve_host", host: "forms.acme.com" }),
      }),
      service
    );
    expect(postRes.status).toBe(401);
  });

  test("registers a brand custom domain via POST and lists tenant domains via GET", async () => {
    const service = createCustomDomainHubService();

    const registerRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify({
          action: "register",
          brandId: "brand-aurora",
          hostname: "forms.aurora.app",
          theme: {
            brandName: "Aurora",
            primaryColor: "#4f46e5",
            backgroundColor: "#ffffff",
          },
          formRoutes: [{ slug: "waitlist", formId: "frm_wait", title: "Waitlist", active: true }],
        }),
      }),
      service
    );

    expect(registerRes.status).toBe(201);
    const registerBody = (await registerRes.json()) as {
      domain: { id: string; hostname: string; status: string };
    };
    expect(registerBody.domain.hostname).toBe("forms.aurora.app");
    expect(registerBody.domain.status).toBe("pending_dns");

    const listRes = await handleGet(
      new Request(BASE_URL, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-alpha" },
      }),
      service
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { domains: { hostname: string }[] };
    expect(listBody.domains).toHaveLength(1);
    expect(listBody.domains[0]?.hostname).toBe("forms.aurora.app");
  });

  test("rejects duplicate global hostname registration across tenants with 409", async () => {
    const service = createCustomDomainHubService();

    const firstRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-1",
        },
        body: JSON.stringify({
          action: "register",
          brandId: "brand-1",
          hostname: "shared.example.com",
          theme: {
            brandName: "One",
            primaryColor: "#000000",
            backgroundColor: "#ffffff",
          },
        }),
      }),
      service
    );
    expect(firstRes.status).toBe(201);

    const duplicateRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-2",
        },
        body: JSON.stringify({
          action: "register",
          brandId: "brand-2",
          hostname: "shared.example.com",
          theme: {
            brandName: "Two",
            primaryColor: "#ffffff",
            backgroundColor: "#000000",
          },
        }),
      }),
      service
    );
    expect(duplicateRes.status).toBe(409);
  });

  test("returns auto-verification guide on DNS failure and activates domain when DNS + TLS succeed", async () => {
    const service = createCustomDomainHubService();

    const regRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-1",
        },
        body: JSON.stringify({
          action: "register",
          brandId: "brand-1",
          hostname: "forms.solaris.io",
          theme: {
            brandName: "Solaris",
            primaryColor: "#ea580c",
            backgroundColor: "#fff7ed",
          },
          formRoutes: [{ slug: "contact", formId: "frm_contact", title: "Contact", active: true }],
        }),
      }),
      service
    );

    const regBody = (await regRes.json()) as {
      domain: { id: string; txtValue: string };
    };

    const failVerifyRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-1",
        },
        body: JSON.stringify({
          action: "verify_dns",
          domainId: regBody.domain.id,
          observedTxtValues: [],
          observedCnameTarget: "",
        }),
      }),
      service
    );

    expect(failVerifyRes.status).toBe(200);
    const failBody = (await failVerifyRes.json()) as {
      verified: boolean;
      domain: { status: string };
      verificationGuide?: { records: { type: string }[]; diagnosticHints: string[] };
    };
    expect(failBody.verified).toBe(false);
    expect(failBody.domain.status).toBe("dns_failed");
    expect(failBody.verificationGuide?.records).toHaveLength(2);

    const passVerifyRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-1",
        },
        body: JSON.stringify({
          action: "verify_dns",
          domainId: regBody.domain.id,
          observedTxtValues: [regBody.domain.txtValue],
          observedCnameTarget: DEFAULT_CNAME_TARGET,
          tlsIssued: true,
        }),
      }),
      service
    );

    expect(passVerifyRes.status).toBe(200);
    const passBody = (await passVerifyRes.json()) as {
      verified: boolean;
      domain: { status: string };
    };
    expect(passBody.verified).toBe(true);
    expect(passBody.domain.status).toBe("active");
  });

  test("resolves active host via GET ?host= with zero platform branding and isolated cookie scope", async () => {
    const service = createCustomDomainHubService();
    const domain = service.registerDomain({
      tenantId: "tenant-1",
      brandId: "brand-1",
      hostname: "portal.lumina.co",
      theme: {
        brandName: "Lumina",
        primaryColor: "#0f172a",
        backgroundColor: "#f8fafc",
      },
      formRoutes: [
        { slug: "apply", formId: "frm_apply", title: "Apply", active: true },
        { slug: "archived", formId: "frm_old", title: "Old", active: false },
      ],
    });
    service.verifyDomainDns({
      tenantId: "tenant-1",
      domainId: domain.id,
      observedTxtValues: [domain.txtValue],
      observedCnameTarget: DEFAULT_CNAME_TARGET,
      tlsIssued: true,
    });

    const res = await handleGet(
      new Request(`${BASE_URL}?host=portal.lumina.co`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-1" },
      }),
      service
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      route: {
        hostname: string;
        cookieScope: string;
        theme: { hidePlatformBranding: boolean };
        activeFormRoutes: { slug: string }[];
      };
    };
    expect(body.route.hostname).toBe("portal.lumina.co");
    expect(body.route.theme.hidePlatformBranding).toBe(true);
    expect(body.route.cookieScope).toBe("SameSite=Lax; Secure; HttpOnly; Domain=portal.lumina.co");
    expect(body.route.activeFormRoutes).toHaveLength(1);
    expect(body.route.activeFormRoutes[0]?.slug).toBe("apply");
  });

  test("returns 403 on cross-tenant DNS verification and host resolution", async () => {
    const service = createCustomDomainHubService();
    const domain = service.registerDomain({
      tenantId: "tenant-owner",
      brandId: "brand-owner",
      hostname: "secure.owner.dev",
      theme: {
        brandName: "Owner",
        primaryColor: "#1d4ed8",
        backgroundColor: "#ffffff",
      },
    });

    const crossVerifyRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-intruder",
        },
        body: JSON.stringify({
          action: "verify_dns",
          domainId: domain.id,
          observedTxtValues: [domain.txtValue],
          observedCnameTarget: DEFAULT_CNAME_TARGET,
          tlsIssued: true,
        }),
      }),
      service
    );
    expect(crossVerifyRes.status).toBe(403);

    service.verifyDomainDns({
      tenantId: "tenant-owner",
      domainId: domain.id,
      observedTxtValues: [domain.txtValue],
      observedCnameTarget: DEFAULT_CNAME_TARGET,
      tlsIssued: true,
    });

    const crossResolveRes = await handleGet(
      new Request(`${BASE_URL}?host=secure.owner.dev`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-intruder" },
      }),
      service
    );
    expect(crossResolveRes.status).toBe(403);
  });
});
