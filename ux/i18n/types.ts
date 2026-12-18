export const R22_F33_FEATURE_ID = "R22-F33" as const;
export const R22_F33_CONTRACT_TIER = "Core-Unique" as const;
export const R22_F33_CONTRACT_VERSION = "internal.core.v1" as const;
export const R22_F33_STORAGE_MODEL = "fmgmake_i18n_override_bundles_f33" as const;
export const R22_F33_CLOUDEVENT_TYPE = "com.meridian.r22.full_i18n_rtl_regional_compliance_pack.v1" as const;

export const DEFAULT_FALLBACK_LOCALE = "en-US" as const;

export const RTL_LANGUAGE_CODES: readonly string[] = ["ar", "he", "fa", "ur"];

export type TextDirection = "ltr" | "rtl";

export type ComplianceFramework = "GDPR" | "CCPA" | "LGPD" | "DPDP" | "PIPL";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface RegionalComplianceRule {
  readonly framework: ComplianceFramework;
  readonly region: string;
  readonly requiresExplicitOptIn: boolean;
  readonly consentBannerRequired: boolean;
  readonly allowNonEssentialCookiesByDefault: boolean;
  readonly maxRetentionDays: number;
  readonly dataLocalizationRequired: boolean;
  readonly dpoContactRequired: boolean;
  readonly rightToErasureDays: number;
  readonly strictDegradedEnforced: boolean;
}

export interface I18nOverrideBundleRecord {
  readonly storageModel: typeof R22_F33_STORAGE_MODEL;
  readonly tenantId: string;
  readonly locale: string;
  readonly direction: TextDirection;
  readonly messages: Readonly<Record<string, string>>;
  readonly checksum: string;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface UpsertOverrideBundleInput {
  readonly tenantId: string;
  readonly locale: string;
  readonly messages: Readonly<Record<string, string>>;
  readonly actorId: string;
}

export interface ResolveLocalizationInput {
  readonly tenantId: string;
  readonly locale: string;
  readonly region: string;
  readonly keys?: readonly string[];
  readonly params?: Readonly<Record<string, string | number>>;
}

export interface ResolvedMessageEntry {
  readonly value: string;
  readonly source: "tenant-override" | "base-locale" | "en-US";
}

export interface ResolvedLocalizationResult {
  readonly featureId: typeof R22_F33_FEATURE_ID;
  readonly contractTier: typeof R22_F33_CONTRACT_TIER;
  readonly contractVersion: typeof R22_F33_CONTRACT_VERSION;
  readonly storageModel: typeof R22_F33_STORAGE_MODEL;
  readonly tenantId: string;
  readonly requestedLocale: string;
  readonly effectiveLocale: string;
  readonly direction: TextDirection;
  readonly degraded: boolean;
  readonly fallbackChain: readonly string[];
  readonly checksum: string;
  readonly compliance: RegionalComplianceRule;
  readonly messages: Readonly<Record<string, string>>;
  readonly resolutionTrace: Readonly<Record<string, ResolvedMessageEntry>>;
}

export interface DegradedModeState {
  readonly tenantId: string;
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface I18nCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof R22_F33_CLOUDEVENT_TYPE;
  readonly source: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: Readonly<Record<string, unknown>>;
}

export interface I18nTenantStatusSnapshot {
  readonly featureId: typeof R22_F33_FEATURE_ID;
  readonly contractTier: typeof R22_F33_CONTRACT_TIER;
  readonly contractVersion: typeof R22_F33_CONTRACT_VERSION;
  readonly storageModel: typeof R22_F33_STORAGE_MODEL;
  readonly tenantId: string;
  readonly degraded: DegradedModeState;
  readonly compliance: RegionalComplianceRule;
  readonly bundles: readonly I18nOverrideBundleRecord[];
  readonly supportedFrameworks: readonly ComplianceFramework[];
}
