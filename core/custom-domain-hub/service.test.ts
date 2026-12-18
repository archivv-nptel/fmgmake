import { describe, expect, test } from "vitest";
import { CustomDomainHubError, DEFAULT_CNAME_TARGET, createCustomDomainHubService, fnv1aHex } from "./index";

describe("CustomDomainHubService", () => {
  test("fnv1aHex generates deterministic 8-character hex digests without node:crypto", () => {
    const first = fnv1aHex("tenant-alpha:forms.acme.com");
    const second = fnv1aHex("tenant-alpha:forms.acme.com");
    const different = fnv1aHex("tenant-beta:forms.acme.com");

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect(first).not.toBe(different);
  });

  test("registerDomain normalizes hostname, forces hidePlatformBranding, and rejects invalid hosts", () => {
    const service = createCustomDomainHubService();

    const record = service.registerDomain({
      tenantId: "tenant-1",
      brandId: "brand-acme",
      hostname: "  Forms.Acme-Corp.COM ",
      theme: {
        brandName: "Acme Corp",
        primaryColor: "#112233",
        backgroundColor: "#ffffff",
      },
      formRoutes: [{ slug: "/onboarding", formId: "form_1", title: "Onboarding", active: true }],
    });

    expect(record.hostname).toBe("forms.acme-corp.com");
    expect(record.status).toBe("pending_dns");
    expect(record.tlsStatus).toBe("not_started");
    expect(record.theme.hidePlatformBranding).toBe(true);
    expect(record.cnameTarget).toBe(DEFAULT_CNAME_TARGET);
    expect(record.txtHost).toBe("_cf-custom-hostname.forms.acme-corp.com");
    expect(record.formRoutes[0]?.slug).toBe("onboarding");

    expect(() =>
      service.registerDomain({
        tenantId: "tenant-1",
        brandId: "brand-acme",
        hostname: "https://forms.acme-corp.com/path",
        theme: {
          brandName: "Acme Corp",
          primaryColor: "#112233",
          backgroundColor: "#ffffff",
        },
      })
    ).toThrow(CustomDomainHubError);
  });

  test("registerDomain blocks global duplicate hostnames across tenants", () => {
    const service = createCustomDomainHubService();

    service.registerDomain({
      tenantId: "tenant-1",
      brandId: "brand-a",
      hostname: "survey.brand.io",
      theme: {
        brandName: "Brand A",
        primaryColor: "#0055ff",
        backgroundColor: "#fafafa",
      },
    });

    let caughtError: unknown;
    try {
      service.registerDomain({
        tenantId: "tenant-2",
        brandId: "brand-b",
        hostname: "SURVEY.BRAND.IO",
        theme: {
          brandName: "Brand B",
          primaryColor: "#ff5500",
          backgroundColor: "#ffffff",
        },
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(CustomDomainHubError);
    if (!(caughtError instanceof CustomDomainHubError)) {
      throw new Error("Expected CustomDomainHubError");
    }
    expect(caughtError.code).toBe("DUPLICATE_HOSTNAME");
    expect(caughtError.statusCode).toBe(409);
  });

  test("verifyDomainDns transitions to dns_failed and generates auto-verification guide with TXT and CNAME records", () => {
    const service = createCustomDomainHubService();
    const registered = service.registerDomain({
      tenantId: "tenant-1",
      brandId: "brand-a",
      hostname: "intake.studio.example",
      theme: {
        brandName: "Studio",
        primaryColor: "#222222",
        backgroundColor: "#ffffff",
      },
    });

    const result = service.verifyDomainDns({
      tenantId: "tenant-1",
      domainId: registered.id,
      observedTxtValues: ["wrong-token"],
      observedCnameTarget: "wrong.target.example",
    });

    expect(result.verified).toBe(false);
    expect(result.record.status).toBe("dns_failed");
    expect(result.record.tlsStatus).toBe("failed");
    expect(result.verificationGuide).toBeDefined();
    expect(result.verificationGuide?.records).toHaveLength(2);
    expect(result.verificationGuide?.records[0]).toMatchObject({
      type: "TXT",
      host: registered.txtHost,
      value: registered.txtValue,
    });
    expect(result.verificationGuide?.records[1]).toMatchObject({
      type: "CNAME",
      host: "intake.studio.example",
      value: DEFAULT_CNAME_TARGET,
    });
    expect(result.verificationGuide?.diagnosticHints.length).toBeGreaterThanOrEqual(2);
  });

  test("verifyDomainDns progresses CF-for-SaaS state machine from pending_dns to provisioning_tls to active", () => {
    const service = createCustomDomainHubService();
    const registered = service.registerDomain({
      tenantId: "tenant-1",
      brandId: "brand-a",
      hostname: "forms.northstar.dev",
      theme: {
        brandName: "Northstar",
        primaryColor: "#0a84ff",
        backgroundColor: "#f5f5f7",
      },
    });

    const tlsProvisioning = service.verifyDomainDns({
      tenantId: "tenant-1",
      domainId: registered.id,
      observedTxtValues: [registered.txtValue],
      observedCnameTarget: DEFAULT_CNAME_TARGET,
      tlsIssued: false,
    });

    expect(tlsProvisioning.verified).toBe(true);
    expect(tlsProvisioning.record.status).toBe("provisioning_tls");
    expect(tlsProvisioning.record.tlsStatus).toBe("issuing");
    expect(tlsProvisioning.verificationGuide).toBeUndefined();

    const activated = service.verifyDomainDns({
      tenantId: "tenant-1",
      domainId: registered.id,
      observedTxtValues: [registered.txtValue],
      observedCnameTarget: DEFAULT_CNAME_TARGET,
      tlsIssued: true,
    });

    expect(activated.verified).toBe(true);
    expect(activated.record.status).toBe("active");
    expect(activated.record.tlsStatus).toBe("active");
  });

  test("resolveHost returns zero-branding theme, isolated cookie scope, and sorted active form routes", () => {
    const service = createCustomDomainHubService();
    const registered = service.registerDomain({
      tenantId: "tenant-1",
      brandId: "brand-zen",
      hostname: "hub.zenforms.co",
      theme: {
        brandName: "Zen Forms",
        primaryColor: "#16a34a",
        backgroundColor: "#ffffff",
        logoUrl: "https://cdn.zenforms.co/logo.svg",
      },
      formRoutes: [
        { slug: "z-feedback", formId: "f_z", title: "Feedback", active: true },
        { slug: "draft-survey", formId: "f_d", title: "Draft", active: false },
        { slug: "a-signup", formId: "f_a", title: "Signup", active: true },
      ],
    });

    expect(() => service.resolveHost("hub.zenforms.co", "tenant-1")).toThrow(CustomDomainHubError);

    service.verifyDomainDns({
      tenantId: "tenant-1",
      domainId: registered.id,
      observedTxtValues: [registered.txtValue],
      observedCnameTarget: DEFAULT_CNAME_TARGET,
      tlsIssued: true,
    });

    const resolved = service.resolveHost("HUB.ZENFORMS.CO:443", "tenant-1");
    expect(resolved.hostname).toBe("hub.zenforms.co");
    expect(resolved.theme.hidePlatformBranding).toBe(true);
    expect(resolved.cookieScope).toBe("SameSite=Lax; Secure; HttpOnly; Domain=hub.zenforms.co");
    expect(resolved.activeFormRoutes.map((route) => route.slug)).toEqual(["a-signup", "z-feedback"]);
  });

  test("enforces strict tenant isolation for listDomains, verifyDomainDns, and resolveHost", () => {
    const service = createCustomDomainHubService();

    const domainA = service.registerDomain({
      tenantId: "tenant-a",
      brandId: "brand-1",
      hostname: "alpha.example.org",
      theme: {
        brandName: "Alpha",
        primaryColor: "#111111",
        backgroundColor: "#ffffff",
      },
    });

    service.registerDomain({
      tenantId: "tenant-b",
      brandId: "brand-2",
      hostname: "beta.example.org",
      theme: {
        brandName: "Beta",
        primaryColor: "#222222",
        backgroundColor: "#ffffff",
      },
    });

    const tenantAList = service.listDomains("tenant-a");
    expect(tenantAList).toHaveLength(1);
    expect(tenantAList[0]?.hostname).toBe("alpha.example.org");

    let verifyError: unknown;
    try {
      service.verifyDomainDns({
        tenantId: "tenant-b",
        domainId: domainA.id,
        observedTxtValues: [domainA.txtValue],
        observedCnameTarget: DEFAULT_CNAME_TARGET,
        tlsIssued: true,
      });
    } catch (error) {
      verifyError = error;
    }

    expect(verifyError).toBeInstanceOf(CustomDomainHubError);
    if (!(verifyError instanceof CustomDomainHubError)) {
      throw new Error("Expected CustomDomainHubError");
    }
    expect(verifyError.code).toBe("FORBIDDEN_TENANT");
    expect(verifyError.statusCode).toBe(403);

    service.verifyDomainDns({
      tenantId: "tenant-a",
      domainId: domainA.id,
      observedTxtValues: [domainA.txtValue],
      observedCnameTarget: DEFAULT_CNAME_TARGET,
      tlsIssued: true,
    });

    let resolveError: unknown;
    try {
      service.resolveHost("alpha.example.org", "tenant-b");
    } catch (error) {
      resolveError = error;
    }

    expect(resolveError).toBeInstanceOf(CustomDomainHubError);
    if (!(resolveError instanceof CustomDomainHubError)) {
      throw new Error("Expected CustomDomainHubError");
    }
    expect(resolveError.code).toBe("FORBIDDEN_TENANT");
    expect(resolveError.statusCode).toBe(403);
  });
});
