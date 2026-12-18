import { z } from "zod";

export const FEATURE_ID = "R22-F38" as const;
export const CONTRACT_TIER = "COL-21" as const;
export const CONTRACT_PACKAGE = "contracts.ui.webshell.npm.v1" as const;
export const DTCG_TOKEN_OWNER = "OWN-13" as const;
export const STORAGE_MODEL = "fmgmake_standalone_webshell_config_f38" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.standalone_web_application.v1" as const;
export const P1_DEPENDENCY = "none" as const;

export const PRIMARY_ROUTE_PATHS = ["/surveys", "/insights", "/rebac", "/billing", "/settings"] as const;

export type PrimaryRoutePath = (typeof PRIMARY_ROUTE_PATHS)[number];

export const L1_SAAS_TIERS = ["starter_free", "xm_pro_49", "enterprise_xm_299"] as const;

export type L1SaasTier = (typeof L1_SAAS_TIERS)[number];

export const DTCG_TOKEN_TYPES = ["color", "dimension", "fontFamily", "number", "duration"] as const;

export type DtcgTokenType = (typeof DTCG_TOKEN_TYPES)[number];

export const DtcgTokenValueSchema = z.object({
  $value: z.union([z.string().min(1), z.number().finite()]),
  $type: z.enum(DTCG_TOKEN_TYPES),
  $description: z.string().min(1).optional(),
});

export type DtcgTokenValue = z.infer<typeof DtcgTokenValueSchema>;

export const PrimaryRoutePathSchema = z.enum(PRIMARY_ROUTE_PATHS);
export const L1SaasTierSchema = z.enum(L1_SAAS_TIERS);

export const ConfigureShellInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  appTitle: z.string().min(1).max(120).optional(),
  customTokens: z.record(z.string().min(1), DtcgTokenValueSchema).optional(),
  disabledRoutes: z.array(PrimaryRoutePathSchema).optional(),
});

export type ConfigureShellInput = z.infer<typeof ConfigureShellInputSchema>;

export const EvaluateVitalsInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  lcpMs: z.number().finite().min(0),
  cls: z.number().finite().min(0),
  inpMs: z.number().finite().min(0),
  wcagCriticalViolations: z.number().int().min(0),
  measuredAt: z.string().datetime().optional(),
});

export type EvaluateVitalsInput = z.infer<typeof EvaluateVitalsInputSchema>;

export const UpgradeTierInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  targetTier: L1SaasTierSchema,
  billingMonths: z.number().int().min(1).max(36).optional(),
});

export type UpgradeTierInput = z.infer<typeof UpgradeTierInputSchema>;

export const SetDegradedModeInputSchema = z.object({
  tenantId: z.string().min(1).optional(),
  active: z.boolean(),
  reason: z.string().min(1).max(240).optional(),
});

export type SetDegradedModeInput = z.infer<typeof SetDegradedModeInputSchema>;

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface RouteManifestEntry {
  readonly path: PrimaryRoutePath;
  readonly title: string;
  readonly icon: string;
  readonly requiredRoles: readonly string[];
  readonly minTier: L1SaasTier;
  readonly enabled: boolean;
  readonly preload: boolean;
}

export interface TierEntitlementSpec {
  readonly tier: L1SaasTier;
  readonly monthlyPriceUsd: number;
  readonly maxActiveSurveys: number;
  readonly maxMonthlyResponses: number;
  readonly customTokensEnabled: boolean;
  readonly rebacGranularPolicies: boolean;
  readonly rolloverCreditRate: number;
}

export interface RolloverCreditLedger {
  readonly tier: L1SaasTier;
  readonly cumulativeL1SpendUsd: number;
  readonly eligibleL2RolloverCreditUsd: number;
  readonly rolloverRate: number;
  readonly updatedAt: string;
}

export interface VitalsBudgetThresholds {
  readonly lcpMaxMs: 1200;
  readonly clsMax: 0.05;
  readonly inpMaxMs: 100;
  readonly wcagMaxCritical: 0;
}

export interface VitalsGateResult {
  readonly passed: boolean;
  readonly lcpMs: number;
  readonly lcpPassed: boolean;
  readonly cls: number;
  readonly clsPassed: boolean;
  readonly inpMs: number;
  readonly inpPassed: boolean;
  readonly wcagCriticalViolations: number;
  readonly wcagPassed: boolean;
  readonly violations: readonly string[];
  readonly evaluatedAt: string;
}

export interface DegradedModeState {
  readonly active: boolean;
  readonly reason: string | null;
  readonly activatedAt: string | null;
}

export interface StandaloneWebshellConfigRecord {
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly appTitle: string;
  readonly tier: L1SaasTier;
  readonly entitlements: TierEntitlementSpec;
  readonly rolloverLedger: RolloverCreditLedger;
  readonly customTokens: Readonly<Record<string, DtcgTokenValue>>;
  readonly disabledRoutes: readonly PrimaryRoutePath[];
  readonly degradedMode: DegradedModeState;
  readonly lastVitalsEvaluation: VitalsGateResult | null;
  readonly updatedAt: string;
}

export type WebShellRenderMode = "normal" | "degraded_static";

export interface StandaloneWebShellManifest {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractPackage: typeof CONTRACT_PACKAGE;
  readonly dtcgTokenOwner: typeof DTCG_TOKEN_OWNER;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly p1Dependency: typeof P1_DEPENDENCY;
  readonly tenantId: string;
  readonly appTitle: string;
  readonly mode: WebShellRenderMode;
  readonly tier: L1SaasTier;
  readonly entitlements: TierEntitlementSpec;
  readonly rolloverLedger: RolloverCreditLedger;
  readonly routes: readonly RouteManifestEntry[];
  readonly tokens: Readonly<Record<string, DtcgTokenValue>>;
  readonly vitalsBudget: {
    readonly thresholds: VitalsBudgetThresholds;
    readonly lastEvaluation: VitalsGateResult | null;
  };
  readonly manifestHash: string;
  readonly degradedReason: string | null;
  readonly generatedAt: string;
}

export interface StandaloneWebCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly source: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: Readonly<Record<string, unknown>>;
}
