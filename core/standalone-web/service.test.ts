import { beforeEach, describe, expect, it } from "vitest";
import {
  CLOUDEVENT_TYPE,
  CONTRACT_PACKAGE,
  CONTRACT_TIER,
  DEFAULT_DTCG_TOKENS,
  DTCG_TOKEN_OWNER,
  FEATURE_ID,
  P1_DEPENDENCY,
  STORAGE_MODEL,
  StandaloneWebError,
  StandaloneWebService,
  computeFnv1aHash,
} from "./index";
import type { ActorContext } from "./index";

describe("StandaloneWebService (R22-F38)", () => {
  let service: StandaloneWebService;
  const tenantAActor: ActorContext = {
    actorId: "user-alice",
    tenantId: "tenant-alpha",
    roles: ["admin"],
  };
  const tenantBActor: ActorContext = {
    actorId: "user-bob",
    tenantId: "tenant-beta",
    roles: ["admin"],
  };

  beforeEach(() => {
    service = new StandaloneWebService();
  });

  it("returns standalone shell manifest with 5 primary routes, DTCG tokens, zero P1 dependency, and deterministic FNV-1a hash", () => {
    const manifestA = service.getShellManifest(tenantAActor);
    const manifestB = service.getShellManifest(tenantAActor);

    expect(manifestA.featureId).toBe(FEATURE_ID);
    expect(manifestA.contractTier).toBe(CONTRACT_TIER);
    expect(manifestA.contractPackage).toBe(CONTRACT_PACKAGE);
    expect(manifestA.dtcgTokenOwner).toBe(DTCG_TOKEN_OWNER);
    expect(manifestA.storageModel).toBe(STORAGE_MODEL);
    expect(manifestA.p1Dependency).toBe(P1_DEPENDENCY);
    expect(manifestA.mode).toBe("normal");
    expect(manifestA.routes.map((route) => route.path)).toEqual([
      "/surveys",
      "/insights",
      "/rebac",
      "/billing",
      "/settings",
    ]);
    expect(manifestA.tokens["color.brand.accent"]).toEqual(DEFAULT_DTCG_TOKENS["color.brand.accent"]);
    expect(manifestA.manifestHash).toMatch(/^fnv1a-[0-9a-f]{16}$/);
    expect(manifestA.manifestHash).toBe(manifestB.manifestHash);
    expect(computeFnv1aHash({ b: 2, a: 1 })).toBe(computeFnv1aHash({ a: 1, b: 2 }));
  });

  it("evaluates Core Web Vitals budget SLA gate (LCP < 1200ms, CLS < 0.05, INP < 100ms, WCAG 2.2 AA 0-critical)", () => {
    const passing = service.evaluateVitals(tenantAActor, {
      lcpMs: 920,
      cls: 0.02,
      inpMs: 65,
      wcagCriticalViolations: 0,
    });
    expect(passing.evaluation.passed).toBe(true);
    expect(passing.evaluation.violations).toHaveLength(0);
    expect(passing.event.type).toBe(CLOUDEVENT_TYPE);

    const failing = service.evaluateVitals(tenantAActor, {
      lcpMs: 1200,
      cls: 0.08,
      inpMs: 100,
      wcagCriticalViolations: 2,
    });
    expect(failing.evaluation.passed).toBe(false);
    expect(failing.evaluation.lcpPassed).toBe(false);
    expect(failing.evaluation.clsPassed).toBe(false);
    expect(failing.evaluation.inpPassed).toBe(false);
    expect(failing.evaluation.wcagPassed).toBe(false);
    expect(failing.evaluation.violations).toHaveLength(4);
  });

  it("tracks L1 SaaS tier upgrades and 100% L1-to-L2 rollover credits", () => {
    const proUpgrade = service.upgradeTier(tenantAActor, {
      targetTier: "xm_pro_49",
      billingMonths: 3,
    });
    expect(proUpgrade.manifest.tier).toBe("xm_pro_49");
    expect(proUpgrade.rolloverLedger.cumulativeL1SpendUsd).toBe(147);
    expect(proUpgrade.rolloverLedger.eligibleL2RolloverCreditUsd).toBe(147);
    expect(proUpgrade.rolloverLedger.rolloverRate).toBe(1.0);

    const rebacRoute = proUpgrade.manifest.routes.find((route) => route.path === "/rebac");
    expect(rebacRoute?.enabled).toBe(true);

    const entUpgrade = service.upgradeTier(tenantAActor, {
      targetTier: "enterprise_xm_299",
      billingMonths: 2,
    });
    expect(entUpgrade.manifest.tier).toBe("enterprise_xm_299");
    expect(entUpgrade.rolloverLedger.cumulativeL1SpendUsd).toBe(745);
    expect(entUpgrade.rolloverLedger.eligibleL2RolloverCreditUsd).toBe(745);
  });

  it("configures custom W3C DTCG tokens and resets them cleanly", () => {
    const baseline = service.getShellManifest(tenantAActor);
    const configured = service.configureShell(tenantAActor, {
      appTitle: "Acme XM Shell",
      customTokens: {
        "color.brand.accent": {
          $value: "#0EA5E9",
          $type: "color",
          $description: "Tenant custom brand cyan",
        },
      },
    });

    expect(configured.manifest.appTitle).toBe("Acme XM Shell");
    expect(configured.manifest.tokens["color.brand.accent"]?.$value).toBe("#0EA5E9");
    expect(configured.manifest.manifestHash).not.toBe(baseline.manifestHash);

    const reset = service.resetCustomTokens(tenantAActor);
    expect(reset.resetCount).toBe(1);
    expect(reset.manifest.tokens["color.brand.accent"]?.$value).toBe(
      DEFAULT_DTCG_TOKENS["color.brand.accent"]?.$value
    );
  });

  it("serves minimal static shell manifest with safe default tokens in [SES-2] degraded mode", () => {
    service.configureShell(tenantAActor, {
      customTokens: {
        "color.brand.accent": {
          $value: "#EC4899",
          $type: "color",
        },
      },
    });

    const degraded = service.setDegradedMode(tenantAActor, {
      active: true,
      reason: "CDN edge token store unavailable",
    });

    expect(degraded.manifest.mode).toBe("degraded_static");
    expect(degraded.manifest.degradedReason).toBe("CDN edge token store unavailable");
    expect(degraded.manifest.routes.map((route) => route.path)).toEqual(["/surveys", "/settings"]);
    expect(degraded.manifest.tokens["color.brand.accent"]?.$value).toBe(
      DEFAULT_DTCG_TOKENS["color.brand.accent"]?.$value
    );

    const recovered = service.setDegradedMode(tenantAActor, { active: false });
    expect(recovered.manifest.mode).toBe("normal");
    expect(recovered.manifest.tokens["color.brand.accent"]?.$value).toBe("#EC4899");
  });

  it("enforces [SES-1] ReBAC tenant isolation against cross-tenant access and records scoped CloudEvents", () => {
    service.configureShell(tenantAActor, { appTitle: "Alpha Portal" });

    expect(() => service.getShellManifest(tenantBActor, tenantAActor.tenantId)).toThrow(StandaloneWebError);

    try {
      service.getShellManifest(tenantBActor, tenantAActor.tenantId);
    } catch (error) {
      expect(error).toBeInstanceOf(StandaloneWebError);
      if (error instanceof StandaloneWebError) {
        expect(error.statusCode).toBe(403);
        expect(error.code).toBe("FORBIDDEN_CROSS_TENANT");
      }
    }

    const alphaEvents = service.listEvents(tenantAActor);
    const betaEvents = service.listEvents(tenantBActor);
    expect(alphaEvents).toHaveLength(1);
    expect(alphaEvents[0]?.type).toBe(CLOUDEVENT_TYPE);
    expect(betaEvents).toHaveLength(0);
  });
});
