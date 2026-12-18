import { describe, expect, it } from "vitest";
import {
  DEFAULT_FALLBACK_LOCALE,
  R22_F33_CLOUDEVENT_TYPE,
  R22_F33_FEATURE_ID,
  R22_F33_STORAGE_MODEL,
  computeBundleChecksum,
  createI18nComplianceService,
  interpolateIcuMessage,
  resolveComplianceRule,
  resolveTextDirection,
} from "./index";

describe("R22-F33 I18nComplianceService", () => {
  it("resolves RTL direction for ar, he, fa, ur and LTR for other locales", () => {
    expect(resolveTextDirection("ar-SA")).toBe("rtl");
    expect(resolveTextDirection("he-IL")).toBe("rtl");
    expect(resolveTextDirection("fa-IR")).toBe("rtl");
    expect(resolveTextDirection("ur-PK")).toBe("rtl");
    expect(resolveTextDirection("en-US")).toBe("ltr");
    expect(resolveTextDirection("de-DE")).toBe("ltr");
    expect(resolveTextDirection("hi-IN")).toBe("ltr");
  });

  it("computes deterministic FNV-1a checksums independent of key insertion order", () => {
    const checksumA = computeBundleChecksum("ar-SA", {
      "z.key": "Zeta",
      "a.key": "Alpha",
    });
    const checksumB = computeBundleChecksum("ar_sa", {
      "a.key": "Alpha",
      "z.key": "Zeta",
    });

    expect(checksumA).toMatch(/^fnv1a-[0-9a-f]{8}$/);
    expect(checksumA).toBe(checksumB);
  });

  it("interpolates ICU placeholders, plural, and select rules across the fallback chain", () => {
    const service = createI18nComplianceService();
    const { bundle, event } = service.upsertOverrideBundle({
      tenantId: "tenant-alpha",
      locale: "ar-SA",
      actorId: "actor-1",
      messages: {
        "app.welcome": "أهلاً بك يا {name} في منصتنا!",
      },
    });

    expect(bundle.storageModel).toBe(R22_F33_STORAGE_MODEL);
    expect(bundle.direction).toBe("rtl");
    expect(event.type).toBe(R22_F33_CLOUDEVENT_TYPE);

    const resolved = service.resolveLocalization({
      tenantId: "tenant-alpha",
      locale: "ar-SA",
      region: "EU",
      keys: ["app.welcome", "app.items", "app.role"],
      params: { name: "Tariq", count: 1, role: "admin" },
    });

    expect(resolved.direction).toBe("rtl");
    expect(resolved.messages["app.welcome"]).toBe("أهلاً بك يا Tariq في منصتنا!");
    expect(resolved.resolutionTrace["app.welcome"]?.source).toBe("tenant-override");
    expect(resolved.messages["app.items"]).toBe("عنصر واحد");
    expect(resolved.resolutionTrace["app.items"]?.source).toBe("base-locale");
    expect(resolved.messages["app.role"]).toBe("Administrator");
    expect(resolved.resolutionTrace["app.role"]?.source).toBe("en-US");
    expect(resolved.fallbackChain).toEqual(["tenant:tenant-alpha:ar-SA", "ar-SA", DEFAULT_FALLBACK_LOCALE]);

    expect(
      interpolateIcuMessage("{count, plural, =0 {Empty} one {Single} other {# items}}", {
        count: 5,
      })
    ).toBe("5 items");
  });

  it("enforces regional compliance pack rules for GDPR, CCPA, LGPD, DPDP, and PIPL", () => {
    const gdpr = resolveComplianceRule("DE");
    const ccpa = resolveComplianceRule("US-CA");
    const lgpd = resolveComplianceRule("BR");
    const dpdp = resolveComplianceRule("IN");
    const pipl = resolveComplianceRule("CN");

    expect(gdpr.framework).toBe("GDPR");
    expect(gdpr.requiresExplicitOptIn).toBe(true);
    expect(gdpr.allowNonEssentialCookiesByDefault).toBe(false);

    expect(ccpa.framework).toBe("CCPA");
    expect(ccpa.requiresExplicitOptIn).toBe(false);
    expect(ccpa.consentBannerRequired).toBe(true);

    expect(lgpd.framework).toBe("LGPD");
    expect(lgpd.rightToErasureDays).toBe(15);

    expect(dpdp.framework).toBe("DPDP");
    expect(dpdp.dataLocalizationRequired).toBe(true);

    expect(pipl.framework).toBe("PIPL");
    expect(pipl.dataLocalizationRequired).toBe(true);
    expect(pipl.maxRetentionDays).toBe(180);
  });

  it("activates SES-2 degraded fallback mode to en-US with strict consent flags", () => {
    const service = createI18nComplianceService();
    service.upsertOverrideBundle({
      tenantId: "tenant-beta",
      locale: "ar-SA",
      actorId: "actor-2",
      messages: {
        "app.welcome": "Custom Arabic override for {name}",
      },
    });

    const toggle = service.setDegradedMode(
      "tenant-beta",
      true,
      "Upstream translation store latency spike",
      "actor-2"
    );
    expect(toggle.state.enabled).toBe(true);
    expect(toggle.event.type).toBe(R22_F33_CLOUDEVENT_TYPE);

    const degradedResult = service.resolveLocalization({
      tenantId: "tenant-beta",
      locale: "ar-SA",
      region: "US-CA",
      keys: ["app.welcome"],
      params: { name: "Sam" },
    });

    expect(degradedResult.degraded).toBe(true);
    expect(degradedResult.effectiveLocale).toBe("en-US");
    expect(degradedResult.direction).toBe("ltr");
    expect(degradedResult.fallbackChain).toEqual(["en-US"]);
    expect(degradedResult.messages["app.welcome"]).toBe("Welcome, Sam!");
    expect(degradedResult.compliance.requiresExplicitOptIn).toBe(true);
    expect(degradedResult.compliance.allowNonEssentialCookiesByDefault).toBe(false);
    expect(degradedResult.compliance.strictDegradedEnforced).toBe(true);
    expect(degradedResult.compliance.maxRetentionDays).toBeLessThanOrEqual(30);
  });

  it("isolates tenant bundles and supports deleting overrides cleanly", () => {
    const service = createI18nComplianceService();
    service.upsertOverrideBundle({
      tenantId: "tenant-one",
      locale: "de-DE",
      actorId: "actor-1",
      messages: { "app.welcome": "Hallo {name}" },
    });
    service.upsertOverrideBundle({
      tenantId: "tenant-two",
      locale: "de-DE",
      actorId: "actor-2",
      messages: { "app.welcome": "Servus {name}" },
    });

    const deleted = service.deleteOverrideBundle("tenant-one", "de-DE", "actor-1");
    expect(deleted.deleted).toBe(true);
    expect(deleted.event?.type).toBe(R22_F33_CLOUDEVENT_TYPE);

    const tenantOneStatus = service.listBundles("tenant-one", "DE");
    const tenantTwoStatus = service.listBundles("tenant-two", "DE");
    expect(tenantOneStatus.featureId).toBe(R22_F33_FEATURE_ID);
    expect(tenantOneStatus.bundles).toHaveLength(0);
    expect(tenantTwoStatus.bundles).toHaveLength(1);
    expect(tenantTwoStatus.bundles[0]?.messages["app.welcome"]).toBe("Servus {name}");
  });
});
