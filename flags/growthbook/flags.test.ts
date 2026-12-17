import { describe, expect, test } from "vitest";
import {
  ADAPTER_TIER,
  CLOUDEVENT_TYPE,
  EXPERIMENT_ASSIGNMENTS_TABLE,
  FlagNotFoundError,
  FlagValidationError,
  GrowthBookFlagService,
  LOCAL_EVAL_SLA_MS,
  MODULE_OWNER,
  MODULE_OWNERSHIP,
  TELEMETRY_CONTRACT,
  type TenantContext,
  TenantIsolationError,
  computeStickyBucket,
  murmurHash3_32,
} from "./index";

const TENANT_A_ADMIN: TenantContext = {
  tenantId: "tenant-alpha",
  actorId: "admin-alpha",
  role: "flag_admin",
};

const TENANT_A_EVALUATOR: TenantContext = {
  tenantId: "tenant-alpha",
  actorId: "sdk-worker-1",
  role: "sdk_evaluator",
};

const TENANT_B_ADMIN: TenantContext = {
  tenantId: "tenant-beta",
  actorId: "admin-beta",
  role: "flag_admin",
};

describe("R22-F25 GrowthBook feature flags and controlled rollout SDK", () => {
  test("pure-TS MurmurHash3 is deterministic and produces distinct digests", () => {
    const first = murmurHash3_32("tenant-alpha:checkout-v2:salt:user-001", 0);
    const repeat = murmurHash3_32("tenant-alpha:checkout-v2:salt:user-001", 0);
    const otherUser = murmurHash3_32("tenant-alpha:checkout-v2:salt:user-002", 0);
    const otherSeed = murmurHash3_32("tenant-alpha:checkout-v2:salt:user-001", 42);

    expect(first).toBe(repeat);
    expect(first).not.toBe(otherUser);
    expect(first).not.toBe(otherSeed);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(0xffffffff);
  });

  test("sticky bucketing produces identical buckets across repeated evaluations", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "new-checkout",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 50,
    });

    const eval1 = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "new-checkout",
      subjectKey: "user-sticky-99",
    });
    const eval2 = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "new-checkout",
      subjectKey: "user-sticky-99",
    });

    expect(eval1.bucket).toBe(eval2.bucket);
    expect(eval1.hashValue).toBe(eval2.hashValue);
    expect(eval1.value).toBe(eval2.value);
    expect(eval1.reason).toBe("percentage_rollout");
  });

  test("percentage rollout respects 0%, 50%, and 100% thresholds", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "rollout-zero",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 0,
    });
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "rollout-full",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 100,
    });
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "rollout-half",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 50,
    });

    let halfEnabledCount = 0;
    for (let i = 0; i < 200; i += 1) {
      const subjectKey = `user-${String(i)}`;
      const zero = service.evaluateFlag(TENANT_A_EVALUATOR, {
        flagKey: "rollout-zero",
        subjectKey,
      });
      const full = service.evaluateFlag(TENANT_A_EVALUATOR, {
        flagKey: "rollout-full",
        subjectKey,
      });
      const half = service.evaluateFlag(TENANT_A_EVALUATOR, {
        flagKey: "rollout-half",
        subjectKey,
      });

      expect(zero.value).toBe(false);
      expect(full.value).toBe(true);
      if (half.value === true) {
        halfEnabledCount += 1;
      }
    }

    expect(halfEnabledCount).toBeGreaterThan(60);
    expect(halfEnabledCount).toBeLessThan(140);
  });

  test("targeting rules evaluate operators in priority order", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "ai-copilot-tier",
      defaultValue: "standard",
      onValue: "standard",
      rolloutPercentage: 0,
      rules: [
        {
          id: "enterprise-beta",
          conditions: [
            { attribute: "plan", operator: "in", value: ["enterprise", "scale"] },
            { attribute: "seats", operator: "gte", value: 25 },
            { attribute: "email", operator: "contains", value: "@meridian.io" },
          ],
          rolloutPercentage: 100,
          value: "enterprise_pro",
        },
        {
          id: "beta-opt-in",
          conditions: [{ attribute: "betaOptIn", operator: "exists" }],
          rolloutPercentage: 100,
          value: "beta_preview",
        },
      ],
    });

    const enterpriseResult = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "ai-copilot-tier",
      subjectKey: "user-ent-1",
      attributes: {
        plan: "enterprise",
        seats: 50,
        email: "cto@meridian.io",
        betaOptIn: true,
      },
    });
    const betaResult = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "ai-copilot-tier",
      subjectKey: "user-beta-2",
      attributes: {
        plan: "starter",
        seats: 5,
        betaOptIn: true,
      },
    });
    const defaultResult = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "ai-copilot-tier",
      subjectKey: "user-std-3",
      attributes: { plan: "starter" },
    });

    expect(enterpriseResult.value).toBe("enterprise_pro");
    expect(enterpriseResult.ruleId).toBe("enterprise-beta");
    expect(enterpriseResult.reason).toBe("targeting_rule");
    expect(betaResult.value).toBe("beta_preview");
    expect(betaResult.ruleId).toBe("beta-opt-in");
    expect(defaultResult.value).toBe("standard");
  });

  test("kill-switch overrides enabled flag and forced subject overrides", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "instant-payouts",
      defaultValue: "off",
      onValue: "on",
      rolloutPercentage: 100,
    });
    service.setForcedOverride(TENANT_A_ADMIN, "instant-payouts", {
      subjectKey: "vip-user",
      value: "vip_fast_lane",
      variationKey: "vip",
    });

    const beforeKill = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "instant-payouts",
      subjectKey: "vip-user",
    });
    expect(beforeKill.value).toBe("vip_fast_lane");
    expect(beforeKill.reason).toBe("forced_override");

    service.setKillSwitch(TENANT_A_ADMIN, "instant-payouts", true, "emergency_off");
    const afterKill = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "instant-payouts",
      subjectKey: "vip-user",
    });

    expect(afterKill.value).toBe("emergency_off");
    expect(afterKill.reason).toBe("kill_switch");
  });

  test("forced overrides can be set and removed cleanly", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "dark-mode",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 0,
    });

    service.setForcedOverride(TENANT_A_ADMIN, "dark-mode", {
      subjectKey: "qa-tester",
      value: true,
      variationKey: "qa_forced_on",
    });
    const forced = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "dark-mode",
      subjectKey: "qa-tester",
    });
    expect(forced.value).toBe(true);
    expect(forced.reason).toBe("forced_override");

    service.removeForcedOverride(TENANT_A_ADMIN, "dark-mode", "qa-tester");
    const restored = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "dark-mode",
      subjectKey: "qa-tester",
    });
    expect(restored.value).toBe(false);
    expect(restored.reason).toBe("percentage_rollout");
  });

  test("experiment evaluation records sticky assignments in fmgmake_experiment_assignments_f25", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "pricing-banner",
      defaultValue: "control",
      rolloutPercentage: 100,
      experimentKey: "exp-pricing-q4",
      variations: [
        { key: "control", value: "control", weight: 50 },
        { key: "treatment", value: "annual_discount", weight: 50 },
      ],
    });

    const eval1 = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "pricing-banner",
      subjectKey: "acct-77",
    });
    const eval2 = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "pricing-banner",
      subjectKey: "acct-77",
    });

    expect(eval1.reason).toBe("experiment_bucket");
    expect(eval1.experimentKey).toBe("exp-pricing-q4");
    expect(eval1.variationKey).toBe(eval2.variationKey);

    const assignments = service.listAssignments(TENANT_A_EVALUATOR, {
      experimentKey: "exp-pricing-q4",
    });
    expect(assignments).toHaveLength(1);
    const firstRecord = assignments[0];
    expect(firstRecord?.tableName).toBe(EXPERIMENT_ASSIGNMENTS_TABLE);
    expect(firstRecord?.tenantId).toBe("tenant-alpha");
    expect(firstRecord?.variationKey).toBe(eval1.variationKey);
  });

  test("[SES-1] enforces ReBAC tenant isolation and role authorization", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "tenant-secret-flag",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 100,
    });

    expect(() =>
      service.upsertFlag(TENANT_A_EVALUATOR, {
        flagKey: "unauthorized-write",
        defaultValue: false,
      })
    ).toThrow(TenantIsolationError);

    expect(() =>
      service.upsertFlag(TENANT_A_ADMIN, {
        flagKey: "cross-tenant-write",
        tenantId: "tenant-beta",
        defaultValue: false,
      })
    ).toThrow(TenantIsolationError);

    const betaFlags = service.listFlags(TENANT_B_ADMIN);
    expect(betaFlags).toHaveLength(0);

    const betaEval = service.evaluateFlag(TENANT_B_ADMIN, {
      flagKey: "tenant-secret-flag",
      subjectKey: "user-b",
      defaultValue: "isolated_default",
    });
    expect(betaEval.value).toBe("isolated_default");
    expect(betaEval.reason).toBe("flag_not_found");
  });

  test("[SES-2] falls back to safe default value when flag store is degraded", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "checkout-payments",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 100,
    });

    service.setStoreDegraded(true);
    const fallbackResult = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "checkout-payments",
      subjectKey: "user-degraded-1",
      defaultValue: "safe_legacy_flow",
    });

    expect(fallbackResult.degraded).toBe(true);
    expect(fallbackResult.reason).toBe("store_degraded_fallback");
    expect(fallbackResult.value).toBe("safe_legacy_flow");
    expect(fallbackResult.variationKey).toBe("degraded_default");
  });

  test("[SES-3] emits CloudEvents with required type and ownership contract", () => {
    const emitted: string[] = [];
    const service = new GrowthBookFlagService({
      onCloudEvent: (event) => {
        emitted.push(event.data.action);
      },
    });

    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "telemetry-flag",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 100,
    });
    service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "telemetry-flag",
      subjectKey: "user-ce-1",
    });

    const events = service.getCloudEvents("tenant-alpha");
    expect(events).toHaveLength(2);
    expect(emitted).toEqual(["flag.upserted", "flag.evaluated"]);
    const evalEvent = events[1];
    expect(evalEvent?.type).toBe(CLOUDEVENT_TYPE);
    expect(evalEvent?.specversion).toBe("1.0");
    expect(evalEvent?.data.ownership).toBe(MODULE_OWNERSHIP);
    expect(evalEvent?.data.contract).toBe(TELEMETRY_CONTRACT);
    expect(evalEvent?.data.adapterTier).toBe(ADAPTER_TIER);
    expect(evalEvent?.data.owner).toBe(MODULE_OWNER);
  });

  test("SLA tracker verifies < 2ms local evaluation compliance and records breaches", () => {
    const ticks = [10, 10.4, 20, 22.75];
    let tickIndex = 0;
    const service = new GrowthBookFlagService({
      clock: () => {
        const value = ticks[tickIndex] ?? 0;
        tickIndex += 1;
        return value;
      },
    });

    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "sla-flag",
      defaultValue: false,
      onValue: true,
      rolloutPercentage: 100,
    });

    const fastEval = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "sla-flag",
      subjectKey: "u1",
    });
    const slowEval = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "sla-flag",
      subjectKey: "u2",
    });

    expect(fastEval.slaMet).toBe(true);
    expect(slowEval.slaMet).toBe(false);

    const snapshot = service.getSlaSnapshot();
    expect(snapshot.thresholdMs).toBe(LOCAL_EVAL_SLA_MS);
    expect(snapshot.totalEvaluations).toBe(2);
    expect(snapshot.breachCount).toBe(1);
    expect(snapshot.complianceRate).toBe(0.5);
    expect(snapshot.maxMs).toBe(2.75);
  });

  test("disabled flag and missing flag return safe defaults", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "paused-feature",
      enabled: false,
      defaultValue: "disabled_value",
      onValue: "enabled_value",
      rolloutPercentage: 100,
    });

    const disabledResult = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "paused-feature",
      subjectKey: "user-1",
    });
    const missingResult = service.evaluateFlag(TENANT_A_EVALUATOR, {
      flagKey: "unknown-flag",
      subjectKey: "user-1",
      defaultValue: "caller_default",
    });

    expect(disabledResult.value).toBe("disabled_value");
    expect(disabledResult.reason).toBe("flag_disabled");
    expect(missingResult.value).toBe("caller_default");
    expect(missingResult.reason).toBe("flag_not_found");
  });

  test("validates flag inputs and throws typed errors for invalid mutations", () => {
    const service = new GrowthBookFlagService();

    expect(() =>
      service.upsertFlag(TENANT_A_ADMIN, {
        flagKey: "bad-rollout",
        defaultValue: false,
        rolloutPercentage: 120,
      })
    ).toThrow(FlagValidationError);

    expect(() => service.setKillSwitch(TENANT_A_ADMIN, "non-existent", true)).toThrow(FlagNotFoundError);
  });

  test("lists tenant flags in deterministic sorted order and exposes bucket helper", () => {
    const service = new GrowthBookFlagService();
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "z-flag",
      defaultValue: false,
    });
    service.upsertFlag(TENANT_A_ADMIN, {
      flagKey: "a-flag",
      defaultValue: true,
    });

    const listed = service.listFlags(TENANT_A_ADMIN);
    expect(listed).toHaveLength(2);
    expect(listed[0]?.flagKey).toBe("a-flag");
    expect(listed[1]?.flagKey).toBe("z-flag");

    const bucketInfo = computeStickyBucket("tenant-alpha", "a-flag", "subject-1", "salt-1", 0);
    expect(bucketInfo.bucket).toBeGreaterThanOrEqual(0);
    expect(bucketInfo.bucket).toBeLessThan(100);
  });
});
