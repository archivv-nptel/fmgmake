import {
  CLOUDEVENT_TYPE,
  CONTRACT_PACKAGE,
  CONTRACT_TIER,
  DTCG_TOKEN_OWNER,
  FEATURE_ID,
  P1_DEPENDENCY,
  STORAGE_MODEL,
} from "./types";
import type {
  ActorContext,
  ConfigureShellInput,
  DtcgTokenValue,
  EvaluateVitalsInput,
  L1SaasTier,
  PrimaryRoutePath,
  RolloverCreditLedger,
  RouteManifestEntry,
  SetDegradedModeInput,
  StandaloneWebCloudEvent,
  StandaloneWebShellManifest,
  StandaloneWebshellConfigRecord,
  TierEntitlementSpec,
  UpgradeTierInput,
  VitalsBudgetThresholds,
  VitalsGateResult,
} from "./types";

export const VITALS_BUDGET_THRESHOLDS: VitalsBudgetThresholds = {
  lcpMaxMs: 1200,
  clsMax: 0.05,
  inpMaxMs: 100,
  wcagMaxCritical: 0,
};

export const TIER_ENTITLEMENTS: Readonly<Record<L1SaasTier, TierEntitlementSpec>> = {
  starter_free: {
    tier: "starter_free",
    monthlyPriceUsd: 0,
    maxActiveSurveys: 5,
    maxMonthlyResponses: 500,
    customTokensEnabled: true,
    rebacGranularPolicies: false,
    rolloverCreditRate: 1.0,
  },
  xm_pro_49: {
    tier: "xm_pro_49",
    monthlyPriceUsd: 49,
    maxActiveSurveys: 50,
    maxMonthlyResponses: 25_000,
    customTokensEnabled: true,
    rebacGranularPolicies: true,
    rolloverCreditRate: 1.0,
  },
  enterprise_xm_299: {
    tier: "enterprise_xm_299",
    monthlyPriceUsd: 299,
    maxActiveSurveys: 500,
    maxMonthlyResponses: 500_000,
    customTokensEnabled: true,
    rebacGranularPolicies: true,
    rolloverCreditRate: 1.0,
  },
};

export const DEFAULT_DTCG_TOKENS: Readonly<Record<string, DtcgTokenValue>> = {
  "color.surface.canvas": {
    $value: "#FFFFFF",
    $type: "color",
    $description: "Primary standalone web shell canvas background",
  },
  "color.surface.elevated": {
    $value: "#F8FAFC",
    $type: "color",
    $description: "Elevated card and panel surface",
  },
  "color.text.primary": {
    $value: "#0F172A",
    $type: "color",
    $description: "High-contrast WCAG 2.2 AA body copy color",
  },
  "color.text.muted": {
    $value: "#475569",
    $type: "color",
    $description: "Secondary metadata text color",
  },
  "color.brand.accent": {
    $value: "#2563EB",
    $type: "color",
    $description: "Primary interactive accent color",
  },
  "color.status.danger": {
    $value: "#DC2626",
    $type: "color",
    $description: "Critical alert and SLA breach color",
  },
  "dimension.radius.md": {
    $value: "8px",
    $type: "dimension",
    $description: "Standard control corner radius",
  },
  "fontFamily.sans": {
    $value: "Inter, system-ui, sans-serif",
    $type: "fontFamily",
    $description: "Standalone shell UI sans-serif font stack",
  },
};

const BASE_ROUTE_REGISTRY: readonly RouteManifestEntry[] = [
  {
    path: "/surveys",
    title: "Surveys",
    icon: "clipboard-list",
    requiredRoles: ["viewer", "editor", "admin"],
    minTier: "starter_free",
    enabled: true,
    preload: true,
  },
  {
    path: "/insights",
    title: "Insights",
    icon: "bar-chart-3",
    requiredRoles: ["viewer", "analyst", "admin"],
    minTier: "starter_free",
    enabled: true,
    preload: true,
  },
  {
    path: "/rebac",
    title: "Access Control",
    icon: "shield-check",
    requiredRoles: ["admin", "security_admin"],
    minTier: "xm_pro_49",
    enabled: true,
    preload: false,
  },
  {
    path: "/billing",
    title: "Billing & Rollover",
    icon: "credit-card",
    requiredRoles: ["admin", "billing_admin"],
    minTier: "starter_free",
    enabled: true,
    preload: false,
  },
  {
    path: "/settings",
    title: "Workspace Settings",
    icon: "settings",
    requiredRoles: ["admin"],
    minTier: "starter_free",
    enabled: true,
    preload: false,
  },
];

const DEGRADED_STATIC_ROUTES: ReadonlySet<PrimaryRoutePath> = new Set(["/surveys", "/settings"]);

const TIER_RANK: Readonly<Record<L1SaasTier, number>> = {
  starter_free: 0,
  xm_pro_49: 1,
  enterprise_xm_299: 2,
};

export class StandaloneWebError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = "StandaloneWebError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    const sortedEntries = entries.toSorted(([a], [b]) => a.localeCompare(b));
    const normalized: Record<string, unknown> = {};
    for (const [key, val] of sortedEntries) {
      normalized[key] = canonicalizeValue(val);
    }
    return normalized;
  }
  return value;
}

/**
 * Pure-TS deterministic 64-bit FNV-1a hash (zero Node crypto dependency).
 */
export function computeFnv1aHash(payload: unknown): string {
  const serialized = JSON.stringify(canonicalizeValue(payload));
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask64 = 0xffffffffffffffffn;

  for (let i = 0; i < serialized.length; i += 1) {
    hash ^= BigInt(serialized.charCodeAt(i));
    hash = (hash * prime) & mask64;
  }

  return `fnv1a-${hash.toString(16).padStart(16, "0")}`;
}

export function evaluateCoreWebVitals(
  input: EvaluateVitalsInput,
  nowIso: string = new Date().toISOString()
): VitalsGateResult {
  const lcpPassed = input.lcpMs < VITALS_BUDGET_THRESHOLDS.lcpMaxMs;
  const clsPassed = input.cls < VITALS_BUDGET_THRESHOLDS.clsMax;
  const inpPassed = input.inpMs < VITALS_BUDGET_THRESHOLDS.inpMaxMs;
  const wcagPassed = input.wcagCriticalViolations === VITALS_BUDGET_THRESHOLDS.wcagMaxCritical;

  const violations: string[] = [];
  if (!lcpPassed) {
    violations.push(
      `LCP ${String(input.lcpMs)}ms exceeds budget (< ${String(VITALS_BUDGET_THRESHOLDS.lcpMaxMs)}ms)`
    );
  }
  if (!clsPassed) {
    violations.push(`CLS ${String(input.cls)} exceeds budget (< ${String(VITALS_BUDGET_THRESHOLDS.clsMax)})`);
  }
  if (!inpPassed) {
    violations.push(
      `INP ${String(input.inpMs)}ms exceeds budget (< ${String(VITALS_BUDGET_THRESHOLDS.inpMaxMs)}ms)`
    );
  }
  if (!wcagPassed) {
    violations.push(`WCAG 2.2 AA critical violations (${String(input.wcagCriticalViolations)}) must be 0`);
  }

  return {
    passed: lcpPassed && clsPassed && inpPassed && wcagPassed,
    lcpMs: input.lcpMs,
    lcpPassed,
    cls: input.cls,
    clsPassed,
    inpMs: input.inpMs,
    inpPassed,
    wcagCriticalViolations: input.wcagCriticalViolations,
    wcagPassed,
    violations,
    evaluatedAt: input.measuredAt ?? nowIso,
  };
}

export class StandaloneWebService {
  private readonly configs = new Map<string, StandaloneWebshellConfigRecord>();
  private readonly events: StandaloneWebCloudEvent[] = [];
  private eventSequence = 0;

  assertTenantAccess(actor: ActorContext, targetTenantId: string): void {
    if (!actor.actorId.trim() || !actor.tenantId.trim()) {
      throw new StandaloneWebError(
        "UNAUTHORIZED_ACTOR",
        401,
        "Authenticated actor context with actorId and tenantId is required."
      );
    }
    if (actor.tenantId !== targetTenantId) {
      throw new StandaloneWebError(
        "FORBIDDEN_CROSS_TENANT",
        403,
        `Cross-tenant access denied for tenant '${targetTenantId}'.`
      );
    }
  }

  private getOrCreateConfig(tenantId: string): StandaloneWebshellConfigRecord {
    const existing = this.configs.get(tenantId);
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    const initialTier: L1SaasTier = "starter_free";
    const initialRecord: StandaloneWebshellConfigRecord = {
      storageModel: STORAGE_MODEL,
      tenantId,
      appTitle: "FMGMake Standalone Web",
      tier: initialTier,
      entitlements: TIER_ENTITLEMENTS[initialTier],
      rolloverLedger: {
        tier: initialTier,
        cumulativeL1SpendUsd: 0,
        eligibleL2RolloverCreditUsd: 0,
        rolloverRate: 1.0,
        updatedAt: now,
      },
      customTokens: {},
      disabledRoutes: [],
      degradedMode: {
        active: false,
        reason: null,
        activatedAt: null,
      },
      lastVitalsEvaluation: null,
      updatedAt: now,
    };

    this.configs.set(tenantId, initialRecord);
    return initialRecord;
  }

  private buildManifest(config: StandaloneWebshellConfigRecord): StandaloneWebShellManifest {
    const isDegraded = config.degradedMode.active;
    const disabledSet = new Set(config.disabledRoutes);
    const currentTierRank = TIER_RANK[config.tier];

    const routes: RouteManifestEntry[] = isDegraded
      ? BASE_ROUTE_REGISTRY.filter((entry) => DEGRADED_STATIC_ROUTES.has(entry.path)).map((entry) => ({
          ...entry,
          enabled: true,
          preload: false,
        }))
      : BASE_ROUTE_REGISTRY.map((entry) => {
          const tierEligible = currentTierRank >= TIER_RANK[entry.minTier];
          return {
            ...entry,
            enabled: tierEligible && !disabledSet.has(entry.path),
          };
        });

    const tokens: Record<string, DtcgTokenValue> = isDegraded
      ? { ...DEFAULT_DTCG_TOKENS }
      : {
          ...DEFAULT_DTCG_TOKENS,
          ...config.customTokens,
        };

    const mode = isDegraded ? "degraded_static" : "normal";
    const degradedReason = isDegraded ? config.degradedMode.reason : null;

    const hashBasis = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractPackage: CONTRACT_PACKAGE,
      dtcgTokenOwner: DTCG_TOKEN_OWNER,
      storageModel: STORAGE_MODEL,
      p1Dependency: P1_DEPENDENCY,
      tenantId: config.tenantId,
      appTitle: config.appTitle,
      mode,
      tier: config.tier,
      routes,
      tokens,
    };

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractPackage: CONTRACT_PACKAGE,
      dtcgTokenOwner: DTCG_TOKEN_OWNER,
      storageModel: STORAGE_MODEL,
      p1Dependency: P1_DEPENDENCY,
      tenantId: config.tenantId,
      appTitle: config.appTitle,
      mode,
      tier: config.tier,
      entitlements: config.entitlements,
      rolloverLedger: config.rolloverLedger,
      routes,
      tokens,
      vitalsBudget: {
        thresholds: VITALS_BUDGET_THRESHOLDS,
        lastEvaluation: config.lastVitalsEvaluation,
      },
      manifestHash: computeFnv1aHash(hashBasis),
      degradedReason,
      generatedAt: new Date().toISOString(),
    };
  }

  private emitCloudEvent(
    tenantId: string,
    actorId: string,
    action: string,
    data: Readonly<Record<string, unknown>>
  ): StandaloneWebCloudEvent {
    this.eventSequence += 1;
    const now = new Date().toISOString();
    const eventId = `r22-f38-${tenantId}-${String(this.eventSequence)}-${computeFnv1aHash({ tenantId, action, seq: this.eventSequence })}`;
    const event: StandaloneWebCloudEvent = {
      specversion: "1.0",
      id: eventId,
      type: CLOUDEVENT_TYPE,
      source: `/fmgmake/standalone-web/${tenantId}`,
      subject: `${STORAGE_MODEL}:${action}`,
      time: now,
      datacontenttype: "application/json",
      data: {
        ...data,
        actorId,
        tenantId,
        action,
      },
    };
    this.events.push(event);
    return event;
  }

  getShellManifest(actor: ActorContext, targetTenantId?: string): StandaloneWebShellManifest {
    const resolvedTenantId = targetTenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    const config = this.getOrCreateConfig(resolvedTenantId);
    return this.buildManifest(config);
  }

  configureShell(
    actor: ActorContext,
    input: ConfigureShellInput
  ): {
    readonly manifest: StandaloneWebShellManifest;
    readonly event: StandaloneWebCloudEvent;
  } {
    const resolvedTenantId = input.tenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    const current = this.getOrCreateConfig(resolvedTenantId);
    const now = new Date().toISOString();

    const mergedCustomTokens: Record<string, DtcgTokenValue> =
      input.customTokens !== undefined
        ? { ...current.customTokens, ...input.customTokens }
        : { ...current.customTokens };

    const updatedDisabledRoutes: readonly PrimaryRoutePath[] =
      input.disabledRoutes !== undefined
        ? [...new Set(input.disabledRoutes)].toSorted((a, b) => a.localeCompare(b))
        : current.disabledRoutes;

    const updated: StandaloneWebshellConfigRecord = {
      ...current,
      appTitle: input.appTitle ?? current.appTitle,
      customTokens: mergedCustomTokens,
      disabledRoutes: updatedDisabledRoutes,
      updatedAt: now,
    };

    this.configs.set(resolvedTenantId, updated);
    const manifest = this.buildManifest(updated);
    const event = this.emitCloudEvent(resolvedTenantId, actor.actorId, "configure_shell", {
      appTitle: updated.appTitle,
      customTokenCount: Object.keys(updated.customTokens).length,
      disabledRoutes: updated.disabledRoutes,
      manifestHash: manifest.manifestHash,
    });

    return { manifest, event };
  }

  evaluateVitals(
    actor: ActorContext,
    input: EvaluateVitalsInput
  ): {
    readonly evaluation: VitalsGateResult;
    readonly manifest: StandaloneWebShellManifest;
    readonly event: StandaloneWebCloudEvent;
  } {
    const resolvedTenantId = input.tenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    const current = this.getOrCreateConfig(resolvedTenantId);
    const now = new Date().toISOString();

    const evaluation = evaluateCoreWebVitals(input, now);
    const updated: StandaloneWebshellConfigRecord = {
      ...current,
      lastVitalsEvaluation: evaluation,
      updatedAt: now,
    };

    this.configs.set(resolvedTenantId, updated);
    const manifest = this.buildManifest(updated);
    const event = this.emitCloudEvent(resolvedTenantId, actor.actorId, "evaluate_vitals", {
      passed: evaluation.passed,
      lcpMs: evaluation.lcpMs,
      cls: evaluation.cls,
      inpMs: evaluation.inpMs,
      wcagCriticalViolations: evaluation.wcagCriticalViolations,
      violations: evaluation.violations,
    });

    return { evaluation, manifest, event };
  }

  upgradeTier(
    actor: ActorContext,
    input: UpgradeTierInput
  ): {
    readonly manifest: StandaloneWebShellManifest;
    readonly rolloverLedger: RolloverCreditLedger;
    readonly event: StandaloneWebCloudEvent;
  } {
    const resolvedTenantId = input.tenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    const current = this.getOrCreateConfig(resolvedTenantId);
    const now = new Date().toISOString();

    const nextEntitlements = TIER_ENTITLEMENTS[input.targetTier];
    const billingMonths = input.billingMonths ?? 1;
    const incrementalSpendUsd = nextEntitlements.monthlyPriceUsd * billingMonths;
    const nextCumulativeSpend = current.rolloverLedger.cumulativeL1SpendUsd + incrementalSpendUsd;
    const nextRolloverCredit = nextCumulativeSpend * nextEntitlements.rolloverCreditRate;

    const rolloverLedger: RolloverCreditLedger = {
      tier: input.targetTier,
      cumulativeL1SpendUsd: nextCumulativeSpend,
      eligibleL2RolloverCreditUsd: nextRolloverCredit,
      rolloverRate: nextEntitlements.rolloverCreditRate,
      updatedAt: now,
    };

    const updated: StandaloneWebshellConfigRecord = {
      ...current,
      tier: input.targetTier,
      entitlements: nextEntitlements,
      rolloverLedger,
      updatedAt: now,
    };

    this.configs.set(resolvedTenantId, updated);
    const manifest = this.buildManifest(updated);
    const event = this.emitCloudEvent(resolvedTenantId, actor.actorId, "upgrade_tier", {
      previousTier: current.tier,
      targetTier: input.targetTier,
      billingMonths,
      incrementalSpendUsd,
      eligibleL2RolloverCreditUsd: rolloverLedger.eligibleL2RolloverCreditUsd,
      manifestHash: manifest.manifestHash,
    });

    return { manifest, rolloverLedger, event };
  }

  setDegradedMode(
    actor: ActorContext,
    input: SetDegradedModeInput
  ): {
    readonly manifest: StandaloneWebShellManifest;
    readonly event: StandaloneWebCloudEvent;
  } {
    const resolvedTenantId = input.tenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    const current = this.getOrCreateConfig(resolvedTenantId);
    const now = new Date().toISOString();

    const updated: StandaloneWebshellConfigRecord = {
      ...current,
      degradedMode: {
        active: input.active,
        reason: input.active ? (input.reason ?? "SES-2 static shell fallback active") : null,
        activatedAt: input.active ? now : null,
      },
      updatedAt: now,
    };

    this.configs.set(resolvedTenantId, updated);
    const manifest = this.buildManifest(updated);
    const event = this.emitCloudEvent(resolvedTenantId, actor.actorId, "set_degraded_mode", {
      active: updated.degradedMode.active,
      reason: updated.degradedMode.reason,
      mode: manifest.mode,
      manifestHash: manifest.manifestHash,
    });

    return { manifest, event };
  }

  resetCustomTokens(
    actor: ActorContext,
    targetTenantId?: string
  ): {
    readonly manifest: StandaloneWebShellManifest;
    readonly resetCount: number;
    readonly event: StandaloneWebCloudEvent;
  } {
    const resolvedTenantId = targetTenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    const current = this.getOrCreateConfig(resolvedTenantId);
    const now = new Date().toISOString();
    const resetCount = Object.keys(current.customTokens).length;

    const updated: StandaloneWebshellConfigRecord = {
      ...current,
      customTokens: {},
      updatedAt: now,
    };

    this.configs.set(resolvedTenantId, updated);
    const manifest = this.buildManifest(updated);
    const event = this.emitCloudEvent(resolvedTenantId, actor.actorId, "reset_tokens", {
      resetCount,
      manifestHash: manifest.manifestHash,
    });

    return { manifest, resetCount, event };
  }

  listEvents(actor: ActorContext, targetTenantId?: string): readonly StandaloneWebCloudEvent[] {
    const resolvedTenantId = targetTenantId ?? actor.tenantId;
    this.assertTenantAccess(actor, resolvedTenantId);
    return this.events.filter((event) => event.source === `/fmgmake/standalone-web/${resolvedTenantId}`);
  }

  clearStore(): void {
    this.configs.clear();
    this.events.length = 0;
    this.eventSequence = 0;
  }
}
