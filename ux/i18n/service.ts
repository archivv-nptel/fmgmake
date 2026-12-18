import {
  DEFAULT_FALLBACK_LOCALE,
  R22_F33_CLOUDEVENT_TYPE,
  R22_F33_CONTRACT_TIER,
  R22_F33_CONTRACT_VERSION,
  R22_F33_FEATURE_ID,
  R22_F33_STORAGE_MODEL,
  RTL_LANGUAGE_CODES,
} from "./types";
import type {
  ComplianceFramework,
  DegradedModeState,
  I18nCloudEvent,
  I18nOverrideBundleRecord,
  I18nTenantStatusSnapshot,
  RegionalComplianceRule,
  ResolveLocalizationInput,
  ResolvedLocalizationResult,
  ResolvedMessageEntry,
  TextDirection,
  UpsertOverrideBundleInput,
} from "./types";

const BASE_LOCALE_CATALOG: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "en-US": {
    "app.welcome": "Welcome, {name}!",
    "app.items": "{count, plural, =0 {No items} one {1 item} other {{count} items}}",
    "app.role": "{role, select, admin {Administrator} editor {Editor} other {Member}}",
    "consent.banner": "We use cookies to provide core functionality and improve your experience.",
    "consent.accept": "Accept",
    "consent.reject": "Reject non-essential",
  },
  "ar-SA": {
    "app.welcome": "مرحبًا، {name}!",
    "app.items": "{count, plural, =0 {لا توجد عناصر} one {عنصر واحد} other {{count} عناصر}}",
    "consent.banner": "نستخدم ملفات تعريف الارتباط لتقديم الوظائف الأساسية وتحسين تجربتك.",
    "consent.accept": "قبول",
    "consent.reject": "رفض غير الضروري",
  },
  "he-IL": {
    "app.welcome": "שלום, {name}!",
    "consent.banner": "אנו משתמשים בעוגיות כדי לספק פונקציונליות בסיסית ולשפר את החוויה שלך.",
    "consent.accept": "אישור",
  },
  "fa-IR": {
    "app.welcome": "خوش آمدید، {name}!",
    "consent.banner": "ما از کوکی‌ها برای ارائه عملکرد اصلی و بهبود تجربه شما استفاده می‌کنیم.",
  },
  "ur-PK": {
    "app.welcome": "خوش آمدید، {name}!",
    "consent.banner": "ہم بنیادی سہولیات اور بہتر تجربے کے لیے کوکیز استعمال کرتے ہیں۔",
  },
  "de-DE": {
    "app.welcome": "Willkommen, {name}!",
    "app.items": "{count, plural, =0 {Keine Einträge} one {1 Eintrag} other {{count} Einträge}}",
    "consent.banner": "Wir verwenden Cookies für grundlegende Funktionen und Datenschutz-Konformität.",
    "consent.accept": "Akzeptieren",
    "consent.reject": "Nur notwendige",
  },
  "pt-BR": {
    "app.welcome": "Bem-vindo, {name}!",
    "consent.banner": "Usamos cookies conforme a LGPD para funcionalidades essenciais.",
    "consent.accept": "Aceitar",
  },
  "hi-IN": {
    "app.welcome": "स्वागत है, {name}!",
    "consent.banner": "हम आवश्यक सेवाओं और डेटा सुरक्षा के लिए कुकीज़ का उपयोग करते हैं।",
    "consent.accept": "स्वीकार करें",
  },
  "zh-CN": {
    "app.welcome": "欢迎，{name}！",
    "consent.banner": "我们依据个人信息保护法使用必要 Cookie 以保障核心功能。",
    "consent.accept": "同意",
  },
  "fr-FR": {
    "app.welcome": "Bienvenue, {name} !",
    "consent.banner": "Nous utilisons des cookies pour les fonctionnalités essentielles.",
    "consent.accept": "Accepter",
  },
  "es-ES": {
    "app.welcome": "¡Bienvenido, {name}!",
    "consent.banner": "Usamos cookies para ofrecer funciones esenciales.",
    "consent.accept": "Aceptar",
  },
};

const SUPPORTED_FRAMEWORKS: readonly ComplianceFramework[] = ["GDPR", "CCPA", "LGPD", "DPDP", "PIPL"];

const FRAMEWORK_RULES: Readonly<
  Record<ComplianceFramework, Omit<RegionalComplianceRule, "region" | "strictDegradedEnforced">>
> = {
  GDPR: {
    framework: "GDPR",
    requiresExplicitOptIn: true,
    consentBannerRequired: true,
    allowNonEssentialCookiesByDefault: false,
    maxRetentionDays: 365,
    dataLocalizationRequired: false,
    dpoContactRequired: true,
    rightToErasureDays: 30,
  },
  CCPA: {
    framework: "CCPA",
    requiresExplicitOptIn: false,
    consentBannerRequired: true,
    allowNonEssentialCookiesByDefault: true,
    maxRetentionDays: 730,
    dataLocalizationRequired: false,
    dpoContactRequired: false,
    rightToErasureDays: 45,
  },
  LGPD: {
    framework: "LGPD",
    requiresExplicitOptIn: true,
    consentBannerRequired: true,
    allowNonEssentialCookiesByDefault: false,
    maxRetentionDays: 365,
    dataLocalizationRequired: false,
    dpoContactRequired: true,
    rightToErasureDays: 15,
  },
  DPDP: {
    framework: "DPDP",
    requiresExplicitOptIn: true,
    consentBannerRequired: true,
    allowNonEssentialCookiesByDefault: false,
    maxRetentionDays: 180,
    dataLocalizationRequired: true,
    dpoContactRequired: true,
    rightToErasureDays: 30,
  },
  PIPL: {
    framework: "PIPL",
    requiresExplicitOptIn: true,
    consentBannerRequired: true,
    allowNonEssentialCookiesByDefault: false,
    maxRetentionDays: 180,
    dataLocalizationRequired: true,
    dpoContactRequired: true,
    rightToErasureDays: 15,
  },
};

const REGION_TO_FRAMEWORK: Readonly<Record<string, ComplianceFramework>> = {
  EU: "GDPR",
  EEA: "GDPR",
  DE: "GDPR",
  FR: "GDPR",
  ES: "GDPR",
  IT: "GDPR",
  NL: "GDPR",
  SE: "GDPR",
  PL: "GDPR",
  IE: "GDPR",
  GB: "GDPR",
  UK: "GDPR",
  "US-CA": "CCPA",
  CA: "CCPA",
  US: "CCPA",
  BR: "LGPD",
  IN: "DPDP",
  CN: "PIPL",
};

export function normalizeLocale(locale: string): string {
  const trimmed = locale.trim().replaceAll("_", "-");
  const parts = trimmed.split("-").filter((part) => part.length > 0);
  if (parts.length === 0) {
    return DEFAULT_FALLBACK_LOCALE;
  }
  const language = (parts[0] ?? "en").toLowerCase();
  if (parts.length === 1) {
    return language;
  }
  const region = (parts[1] ?? "").toUpperCase();
  const rest = parts.slice(2);
  return [language, region, ...rest].join("-");
}

export function extractPrimaryLanguage(locale: string): string {
  const normalized = normalizeLocale(locale);
  const dashIndex = normalized.indexOf("-");
  return dashIndex === -1 ? normalized : normalized.slice(0, dashIndex);
}

export function resolveTextDirection(locale: string): TextDirection {
  const language = extractPrimaryLanguage(locale);
  return RTL_LANGUAGE_CODES.includes(language) ? "rtl" : "ltr";
}

/**
 * Pure TypeScript 32-bit FNV-1a checksum (deterministic across runtimes, zero Node crypto dependency).
 */
export function computeFnv1aChecksum(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, "0")}`;
}

export function computeBundleChecksum(locale: string, messages: Readonly<Record<string, string>>): string {
  const sortedKeys = Object.keys(messages).toSorted((a, b) => a.localeCompare(b));
  const canonicalPayload = JSON.stringify({
    locale: normalizeLocale(locale),
    entries: sortedKeys.map((key) => [key, messages[key] ?? ""]),
  });
  return computeFnv1aChecksum(canonicalPayload);
}

export function resolveComplianceRule(region: string, degraded = false): RegionalComplianceRule {
  const normalizedRegion = region.trim().toUpperCase() || "EU";
  const directFramework = SUPPORTED_FRAMEWORKS.find((framework) => framework === normalizedRegion);
  const framework: ComplianceFramework = directFramework ?? REGION_TO_FRAMEWORK[normalizedRegion] ?? "GDPR";
  const baseRule = FRAMEWORK_RULES[framework];

  if (degraded) {
    return {
      framework: baseRule.framework,
      region: normalizedRegion,
      requiresExplicitOptIn: true,
      consentBannerRequired: true,
      allowNonEssentialCookiesByDefault: false,
      maxRetentionDays: Math.min(baseRule.maxRetentionDays, 30),
      dataLocalizationRequired: baseRule.dataLocalizationRequired,
      dpoContactRequired: true,
      rightToErasureDays: Math.min(baseRule.rightToErasureDays, 15),
      strictDegradedEnforced: true,
    };
  }

  return {
    framework: baseRule.framework,
    region: normalizedRegion,
    requiresExplicitOptIn: baseRule.requiresExplicitOptIn,
    consentBannerRequired: baseRule.consentBannerRequired,
    allowNonEssentialCookiesByDefault: baseRule.allowNonEssentialCookiesByDefault,
    maxRetentionDays: baseRule.maxRetentionDays,
    dataLocalizationRequired: baseRule.dataLocalizationRequired,
    dpoContactRequired: baseRule.dpoContactRequired,
    rightToErasureDays: baseRule.rightToErasureDays,
    strictDegradedEnforced: false,
  };
}

function parseIcuBranches(body: string): Readonly<Record<string, string>> {
  const branches: Record<string, string> = {};
  let index = 0;

  while (index < body.length) {
    while (index < body.length && /\s/.test(body[index] ?? "")) {
      index += 1;
    }
    if (index >= body.length) {
      break;
    }

    const keyStart = index;
    while (index < body.length && body[index] !== "{" && !/\s/.test(body[index] ?? "")) {
      index += 1;
    }
    const key = body.slice(keyStart, index).trim();

    while (index < body.length && body[index] !== "{") {
      index += 1;
    }
    if (body[index] !== "{") {
      break;
    }

    index += 1;
    const valueStart = index;
    let depth = 1;
    while (index < body.length && depth > 0) {
      const ch = body[index];
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      }
      if (depth > 0) {
        index += 1;
      }
    }
    const value = body.slice(valueStart, index);
    if (key.length > 0) {
      branches[key] = value;
    }
    index += 1;
  }

  return branches;
}

export function interpolateIcuMessage(
  template: string,
  params?: Readonly<Record<string, string | number>>
): string {
  if (!params || Object.keys(params).length === 0) {
    return template;
  }

  let output = "";
  let index = 0;

  while (index < template.length) {
    const ch = template[index];
    if (ch !== "{") {
      output += ch ?? "";
      index += 1;
      continue;
    }

    let depth = 1;
    let cursor = index + 1;
    while (cursor < template.length && depth > 0) {
      if (template[cursor] === "{") {
        depth += 1;
      } else if (template[cursor] === "}") {
        depth -= 1;
      }
      cursor += 1;
    }

    if (depth !== 0) {
      output += template.slice(index);
      break;
    }

    const token = template.slice(index + 1, cursor - 1).trim();
    const firstComma = token.indexOf(",");

    if (firstComma === -1) {
      const value = params[token];
      output += value !== undefined ? String(value) : `{${token}}`;
    } else {
      const variableName = token.slice(0, firstComma).trim();
      const rest = token.slice(firstComma + 1);
      const secondComma = rest.indexOf(",");
      if (secondComma === -1) {
        output += `{${token}}`;
      } else {
        const formatType = rest.slice(0, secondComma).trim().toLowerCase();
        const body = rest.slice(secondComma + 1).trim();
        const branches = parseIcuBranches(body);
        const rawParam = params[variableName];

        if (formatType === "plural") {
          const numericValue = typeof rawParam === "number" ? rawParam : Number(rawParam ?? 0);
          const exactKey = `=${String(numericValue)}`;
          const selected =
            branches[exactKey] ??
            (numericValue === 1 ? branches["one"] : undefined) ??
            branches["other"] ??
            "";
          const replaced = selected.replaceAll("#", String(numericValue));
          output += interpolateIcuMessage(replaced, params);
        } else if (formatType === "select") {
          const selectKey = rawParam !== undefined ? String(rawParam) : "other";
          const selected = branches[selectKey] ?? branches["other"] ?? "";
          output += interpolateIcuMessage(selected, params);
        } else {
          output += rawParam !== undefined ? String(rawParam) : `{${token}}`;
        }
      }
    }

    index = cursor;
  }

  return output;
}

function findBaseLocaleCatalog(
  locale: string
): { matchedLocale: string; messages: Readonly<Record<string, string>> } | null {
  const normalized = normalizeLocale(locale);
  const direct = BASE_LOCALE_CATALOG[normalized];
  if (direct) {
    return { matchedLocale: normalized, messages: direct };
  }

  const language = extractPrimaryLanguage(normalized);
  const candidateKey = Object.keys(BASE_LOCALE_CATALOG)
    .toSorted((a, b) => a.localeCompare(b))
    .find((key) => extractPrimaryLanguage(key) === language);

  if (candidateKey) {
    const candidate = BASE_LOCALE_CATALOG[candidateKey];
    if (candidate) {
      return { matchedLocale: candidateKey, messages: candidate };
    }
  }

  return null;
}

export class I18nComplianceService {
  private readonly bundlesByTenant = new Map<string, Map<string, I18nOverrideBundleRecord>>();
  private readonly degradedByTenant = new Map<string, DegradedModeState>();
  private readonly events: I18nCloudEvent[] = [];
  private eventSequence = 0;

  private emitEvent(
    tenantId: string,
    subject: string,
    data: Readonly<Record<string, unknown>>
  ): I18nCloudEvent {
    this.eventSequence += 1;
    const event: I18nCloudEvent = {
      specversion: "1.0",
      id: `evt-r22-f33-${String(this.eventSequence).padStart(6, "0")}`,
      type: R22_F33_CLOUDEVENT_TYPE,
      source: `/meridian/r22/f33/tenants/${tenantId}`,
      subject,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data,
    };
    this.events.push(event);
    return event;
  }

  public getDegradedMode(tenantId: string): DegradedModeState {
    const existing = this.degradedByTenant.get(tenantId);
    if (existing) {
      return existing;
    }
    return {
      tenantId,
      enabled: false,
      reason: null,
      updatedAt: new Date(0).toISOString(),
      updatedBy: "system",
    };
  }

  public setDegradedMode(
    tenantId: string,
    enabled: boolean,
    reason?: string,
    actorId = "system"
  ): { state: DegradedModeState; event: I18nCloudEvent } {
    const state: DegradedModeState = {
      tenantId,
      enabled,
      reason: enabled ? (reason ?? "SES-2 degraded fallback active") : null,
      updatedAt: new Date().toISOString(),
      updatedBy: actorId,
    };
    this.degradedByTenant.set(tenantId, state);
    const event = this.emitEvent(tenantId, `degraded-mode/${enabled ? "enabled" : "disabled"}`, {
      tenantId,
      enabled,
      reason: state.reason,
      actorId,
    });
    return { state, event };
  }

  public upsertOverrideBundle(input: UpsertOverrideBundleInput): {
    bundle: I18nOverrideBundleRecord;
    event: I18nCloudEvent;
  } {
    const normalizedLocale = normalizeLocale(input.locale);
    let tenantMap = this.bundlesByTenant.get(input.tenantId);
    if (!tenantMap) {
      tenantMap = new Map<string, I18nOverrideBundleRecord>();
      this.bundlesByTenant.set(input.tenantId, tenantMap);
    }

    const existing = tenantMap.get(normalizedLocale);
    const sortedEntries: Record<string, string> = {};
    for (const key of Object.keys(input.messages).toSorted((a, b) => a.localeCompare(b))) {
      const value = input.messages[key];
      if (value !== undefined) {
        sortedEntries[key] = value;
      }
    }

    const record: I18nOverrideBundleRecord = {
      storageModel: R22_F33_STORAGE_MODEL,
      tenantId: input.tenantId,
      locale: normalizedLocale,
      direction: resolveTextDirection(normalizedLocale),
      messages: sortedEntries,
      checksum: computeBundleChecksum(normalizedLocale, sortedEntries),
      version: (existing?.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: input.actorId,
    };

    tenantMap.set(normalizedLocale, record);
    const event = this.emitEvent(input.tenantId, `override-bundle/${normalizedLocale}`, {
      action: "upsert",
      tenantId: input.tenantId,
      locale: normalizedLocale,
      checksum: record.checksum,
      version: record.version,
      actorId: input.actorId,
    });

    return { bundle: record, event };
  }

  public deleteOverrideBundle(
    tenantId: string,
    locale: string,
    actorId = "system"
  ): { deleted: boolean; locale: string; event: I18nCloudEvent | null } {
    const normalizedLocale = normalizeLocale(locale);
    const tenantMap = this.bundlesByTenant.get(tenantId);
    if (!tenantMap || !tenantMap.has(normalizedLocale)) {
      return { deleted: false, locale: normalizedLocale, event: null };
    }

    tenantMap.delete(normalizedLocale);
    const event = this.emitEvent(tenantId, `override-bundle/${normalizedLocale}`, {
      action: "delete",
      tenantId,
      locale: normalizedLocale,
      actorId,
    });
    return { deleted: true, locale: normalizedLocale, event };
  }

  public listBundles(tenantId: string, region = "EU"): I18nTenantStatusSnapshot {
    const tenantMap = this.bundlesByTenant.get(tenantId);
    const bundles = tenantMap
      ? Array.from(tenantMap.values()).toSorted((a, b) => a.locale.localeCompare(b.locale))
      : [];
    const degraded = this.getDegradedMode(tenantId);

    return {
      featureId: R22_F33_FEATURE_ID,
      contractTier: R22_F33_CONTRACT_TIER,
      contractVersion: R22_F33_CONTRACT_VERSION,
      storageModel: R22_F33_STORAGE_MODEL,
      tenantId,
      degraded,
      compliance: resolveComplianceRule(region, degraded.enabled),
      bundles,
      supportedFrameworks: SUPPORTED_FRAMEWORKS,
    };
  }

  public resolveLocalization(input: ResolveLocalizationInput): ResolvedLocalizationResult {
    const requestedLocale = normalizeLocale(input.locale);
    const degradedState = this.getDegradedMode(input.tenantId);
    const fallbackCatalog = BASE_LOCALE_CATALOG[DEFAULT_FALLBACK_LOCALE] ?? {};

    if (degradedState.enabled) {
      const targetKeys =
        input.keys && input.keys.length > 0
          ? input.keys
          : Object.keys(fallbackCatalog).toSorted((a, b) => a.localeCompare(b));
      const messages: Record<string, string> = {};
      const resolutionTrace: Record<string, ResolvedMessageEntry> = {};

      for (const key of targetKeys) {
        const rawTemplate = fallbackCatalog[key] ?? key;
        const interpolated = interpolateIcuMessage(rawTemplate, input.params);
        messages[key] = interpolated;
        resolutionTrace[key] = {
          value: interpolated,
          source: "en-US",
        };
      }

      return {
        featureId: R22_F33_FEATURE_ID,
        contractTier: R22_F33_CONTRACT_TIER,
        contractVersion: R22_F33_CONTRACT_VERSION,
        storageModel: R22_F33_STORAGE_MODEL,
        tenantId: input.tenantId,
        requestedLocale,
        effectiveLocale: DEFAULT_FALLBACK_LOCALE,
        direction: resolveTextDirection(DEFAULT_FALLBACK_LOCALE),
        degraded: true,
        fallbackChain: [DEFAULT_FALLBACK_LOCALE],
        checksum: computeBundleChecksum(DEFAULT_FALLBACK_LOCALE, messages),
        compliance: resolveComplianceRule(input.region, true),
        messages,
        resolutionTrace,
      };
    }

    const tenantMap = this.bundlesByTenant.get(input.tenantId);
    const tenantOverride = tenantMap?.get(requestedLocale);
    const baseMatch = findBaseLocaleCatalog(requestedLocale);

    const fallbackChain: string[] = [];
    if (tenantOverride) {
      fallbackChain.push(`tenant:${input.tenantId}:${tenantOverride.locale}`);
    }
    if (baseMatch && baseMatch.matchedLocale !== DEFAULT_FALLBACK_LOCALE) {
      fallbackChain.push(baseMatch.matchedLocale);
    }
    fallbackChain.push(DEFAULT_FALLBACK_LOCALE);

    const keySet = new Set<string>();
    if (input.keys && input.keys.length > 0) {
      for (const key of input.keys) {
        keySet.add(key);
      }
    } else {
      for (const key of Object.keys(fallbackCatalog)) {
        keySet.add(key);
      }
      if (baseMatch) {
        for (const key of Object.keys(baseMatch.messages)) {
          keySet.add(key);
        }
      }
      if (tenantOverride) {
        for (const key of Object.keys(tenantOverride.messages)) {
          keySet.add(key);
        }
      }
    }

    const sortedKeys = Array.from(keySet).toSorted((a, b) => a.localeCompare(b));
    const messages: Record<string, string> = {};
    const resolutionTrace: Record<string, ResolvedMessageEntry> = {};

    for (const key of sortedKeys) {
      const overrideVal = tenantOverride?.messages[key];
      const baseVal = baseMatch?.messages[key];
      const fallbackVal = fallbackCatalog[key];

      let rawTemplate = key;
      let source: ResolvedMessageEntry["source"] = "en-US";

      if (overrideVal !== undefined) {
        rawTemplate = overrideVal;
        source = "tenant-override";
      } else if (baseVal !== undefined) {
        rawTemplate = baseVal;
        source = baseMatch?.matchedLocale === DEFAULT_FALLBACK_LOCALE ? "en-US" : "base-locale";
      } else if (fallbackVal !== undefined) {
        rawTemplate = fallbackVal;
        source = "en-US";
      }

      const interpolated = interpolateIcuMessage(rawTemplate, input.params);
      messages[key] = interpolated;
      resolutionTrace[key] = { value: interpolated, source };
    }

    const effectiveLocale = tenantOverride?.locale ?? baseMatch?.matchedLocale ?? DEFAULT_FALLBACK_LOCALE;

    return {
      featureId: R22_F33_FEATURE_ID,
      contractTier: R22_F33_CONTRACT_TIER,
      contractVersion: R22_F33_CONTRACT_VERSION,
      storageModel: R22_F33_STORAGE_MODEL,
      tenantId: input.tenantId,
      requestedLocale,
      effectiveLocale,
      direction: resolveTextDirection(requestedLocale),
      degraded: false,
      fallbackChain,
      checksum: computeBundleChecksum(effectiveLocale, messages),
      compliance: resolveComplianceRule(input.region, false),
      messages,
      resolutionTrace,
    };
  }

  public getEvents(tenantId?: string): readonly I18nCloudEvent[] {
    if (!tenantId) {
      return [...this.events];
    }
    const prefix = `/meridian/r22/f33/tenants/${tenantId}`;
    return this.events.filter((evt) => evt.source === prefix);
  }
}

export function createI18nComplianceService(): I18nComplianceService {
  return new I18nComplianceService();
}

export const defaultI18nComplianceService = createI18nComplianceService();
