import { z } from "zod";

export const BATCH7_CONTRACTS = {
  f31: {
    featureId: "R22-F31",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.air_gapped_sovereign_docker_helm_bundle.v1",
    routeSlug: "air-gapped-sovereign-docker-helm-bundle",
    tableName: "fmgmake_deployment_release_meta_f31",
    slaDesc: "< 90s cold cluster boot",
  },
  f32: {
    featureId: "R22-F32",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.sandboxed_plugin_marketplace_hook_runtime.v1",
    routeSlug: "sandboxed-plugin-marketplace-hook-runtime",
    tableName: "fmgmake_installed_extensions_f32",
    slaDesc: "< 20ms sandboxed hook cold-start",
  },
  f33: {
    featureId: "R22-F33",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.full_i18n_rtl_regional_compliance_pack.v1",
    routeSlug: "full-i18n-rtl-regional-compliance-pack",
    tableName: "fmgmake_i18n_override_bundles_f33",
    slaDesc: "< 15KB gzipped per locale bundle",
  },
  f34: {
    featureId: "R22-F34",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.offline_first_responsive_pwa_push_alerts.v1",
    routeSlug: "offline-first-responsive-pwa-push-alerts",
    tableName: "fmgmake_mobile_sync_cursors_f34",
    slaDesc: "Lighthouse PWA >= 95",
  },
  f35: {
    featureId: "R22-F35",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.self_optimizing_autonomous_domain_agent_v2.v1",
    routeSlug: "self-optimizing-autonomous-domain-agent-v2",
    tableName: "fmgmake_autonomous_agent_runs_f35",
    slaDesc: "< 1.5s sandbox spin-up",
  },
} as const;

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const f31SovereignBundleInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  releaseVersion: z
    .string()
    .min(3)
    .max(64)
    .regex(/^v?\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/),
  helmChartName: z.string().min(2).max(128),
  targetCluster: z.string().min(2).max(128),
  airGappedRegistry: z
    .string()
    .min(3)
    .max(255)
    .regex(/^[a-zA-Z0-9.-]+(:\d+)?(\/[a-zA-Z0-9._-]+)*$/),
  imageDigests: z
    .array(
      z.object({
        image: z.string().min(2).max(160),
        sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      })
    )
    .min(1)
    .max(32),
  simulateRegistryDegraded: z.boolean().optional(),
});

export type F31SovereignBundleInput = z.infer<typeof f31SovereignBundleInputSchema>;

export const f32PluginRuntimeInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  pluginId: z
    .string()
    .min(3)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9._-]{2,127}$/),
  pluginVersion: z.string().min(3).max(32),
  hookPoint: z.enum(["before_submit", "after_submit", "on_render", "on_export"]),
  requestedCapabilities: z.array(z.string().min(2).max(64)).min(1).max(12),
  hookPayloadJson: z.record(z.string(), z.unknown()).default({}),
  simulateSandboxDegraded: z.boolean().optional(),
});

export type F32PluginRuntimeInput = z.infer<typeof f32PluginRuntimeInputSchema>;

export const f33I18nPackInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  localeCode: z
    .string()
    .min(2)
    .max(16)
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/),
  complianceRegime: z.enum(["gdpr", "dpdp", "ccpa", "lgpd", "default"]),
  messages: z.record(z.string().min(1).max(120), z.string().min(1).max(1_000)),
});

export type F33I18nPackInput = z.infer<typeof f33I18nPackInputSchema>;

export const f34PwaSyncInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  deviceId: z.string().min(3).max(128),
  lastCursorSeq: z.number().int().min(0).default(0),
  mutations: z
    .array(
      z.object({
        mutationId: z.string().min(2).max(128),
        entity: z.enum(["response", "draft", "preference"]),
        op: z.enum(["upsert", "delete"]),
      })
    )
    .max(100),
  pushSubscriptionJson: z.string().min(8).max(4_096).optional(),
  serviceWorkerVersion: z.string().min(2).max(32).default("fmgmake-sw-v1"),
  simulateOfflineQueueDegraded: z.boolean().optional(),
});

export type F34PwaSyncInput = z.infer<typeof f34PwaSyncInputSchema>;

export const f35AgentRunInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  domainGoal: z.string().min(4).max(1_000),
  maxSteps: z.number().int().min(1).max(8).default(4),
  plannedActions: z.array(z.string().min(2).max(160)).min(1).max(12),
  simulateModelDegraded: z.boolean().optional(),
});

export type F35AgentRunInput = z.infer<typeof f35AgentRunInputSchema>;
