import { z } from "zod";

export const FEATURE_ID = "R22-F32" as const;
export const CONTRACT_TIER = "Core-Unique" as const;
export const CONTRACT_VERSION = "internal.core.v1" as const;
export const STORAGE_MODEL = "fmgmake_installed_extensions_f32" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.sandboxed_plugin_marketplace_hook_runtime.v1" as const;

export const ActorRoleSchema = z.enum(["admin", "operator", "viewer"]);
export type ActorRole = z.infer<typeof ActorRoleSchema>;

export const PluginCapabilitySchema = z.enum([
  "survey:read",
  "response:transform",
  "webhook:emit",
  "ui:panel",
]);
export type PluginCapability = z.infer<typeof PluginCapabilitySchema>;

export const PluginTrustTierSchema = z.enum(["first_party", "verified_marketplace", "third_party"]);
export type PluginTrustTier = z.infer<typeof PluginTrustTierSchema>;

export const PluginStatusSchema = z.enum(["enabled", "disabled", "revoked"]);
export type PluginStatus = z.infer<typeof PluginStatusSchema>;

export const HookPointSchema = z.enum([
  "survey.before_render",
  "response.on_submit",
  "response.post_transform",
  "webhook.before_emit",
  "ui.panel_hydrate",
]);
export type HookPoint = z.infer<typeof HookPointSchema>;

export const ResourceBudgetSchema = z.object({
  maxCpuMs: z.number().int().min(1).max(5000).default(150),
  maxMemoryMb: z.number().int().min(4).max(512).default(64),
  timeoutMs: z.number().int().min(10).max(10000).default(500),
});
export type ResourceBudget = z.infer<typeof ResourceBudgetSchema>;

export const DEFAULT_RESOURCE_BUDGET: ResourceBudget = {
  maxCpuMs: 150,
  maxMemoryMb: 64,
  timeoutMs: 500,
};

export const PluginInstallInputSchema = z.object({
  pluginId: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9._-]*$/),
  name: z.string().trim().min(2).max(120),
  version: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+$/),
  publisher: z.string().trim().min(2).max(100),
  trustTier: PluginTrustTierSchema,
  sourceBundle: z.string().min(1).max(50000),
  expectedChecksum: z
    .string()
    .regex(/^fnv1a-[0-9a-f]{8}$/)
    .optional(),
  capabilities: z.array(PluginCapabilitySchema).min(1).max(4),
  hooks: z.array(HookPointSchema).min(1).max(5),
  budget: ResourceBudgetSchema.partial().optional(),
  enabled: z.boolean().optional(),
});
export type PluginInstallInput = z.infer<typeof PluginInstallInputSchema>;

export const HookExecutionInputSchema = z.object({
  pluginId: z.string().trim().min(3).max(80),
  hookPoint: HookPointSchema,
  requiredCapability: PluginCapabilitySchema,
  payload: z.record(z.string(), z.unknown()),
  simulatedCpuMs: z.number().int().min(0).max(60000).optional(),
  simulatedMemoryMb: z.number().int().min(0).max(4096).optional(),
  simulatedDurationMs: z.number().int().min(0).max(60000).optional(),
});
export type HookExecutionInput = z.infer<typeof HookExecutionInputSchema>;

export const SetDegradedModeInputSchema = z.object({
  degraded: z.boolean(),
  reason: z.string().trim().min(3).max(240).optional(),
});
export type SetDegradedModeInput = z.infer<typeof SetDegradedModeInputSchema>;

export interface ActorContext {
  actorId: string;
  tenantId: string;
  roles: ActorRole[];
}

export interface InstalledExtensionRecord {
  storageModel: typeof STORAGE_MODEL;
  pluginId: string;
  tenantId: string;
  name: string;
  version: string;
  publisher: string;
  trustTier: PluginTrustTier;
  status: PluginStatus;
  checksum: string;
  signatureVerified: boolean;
  capabilities: PluginCapability[];
  hooks: HookPoint[];
  budget: ResourceBudget;
  installedBy: string;
  installedAt: string;
  updatedAt: string;
  revokedAt?: string;
  revokedBy?: string;
}

export interface CloudEventEnvelope<TData> {
  specversion: "1.0";
  id: string;
  type: typeof CLOUD_EVENT_TYPE;
  source: string;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  tenantid: string;
  data: TData;
}

export type HookExecutionOutcome =
  | "executed"
  | "degraded_passthrough"
  | "blocked_budget"
  | "blocked_capability"
  | "blocked_sandbox";

export interface HookExecutionMetrics {
  cpuMs: number;
  memoryMb: number;
  durationMs: number;
}

export interface HookExecutionResult {
  executionId: string;
  pluginId: string;
  tenantId: string;
  hookPoint: HookPoint;
  outcome: HookExecutionOutcome;
  degradedMode: boolean;
  sandboxIsolated: boolean;
  outputPayload: Record<string, unknown>;
  metrics: HookExecutionMetrics;
  reason?: string;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
}

export interface RuntimeTelemetry {
  featureId: typeof FEATURE_ID;
  contractTier: typeof CONTRACT_TIER;
  contractVersion: typeof CONTRACT_VERSION;
  storageModel: typeof STORAGE_MODEL;
  degradedMode: boolean;
  degradedReason?: string;
  totalInstalled: number;
  enabledCount: number;
  revokedCount: number;
  executionsTotal: number;
  degradedPassthroughCount: number;
  budgetViolationCount: number;
  capabilityViolationCount: number;
  cloudEventsEmitted: number;
}

export interface RuntimeOverview {
  tenantId: string;
  plugins: InstalledExtensionRecord[];
  telemetry: RuntimeTelemetry;
  recentEvents: CloudEventEnvelope<Record<string, unknown>>[];
}

export interface PluginMutationResult {
  plugin: InstalledExtensionRecord;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
}

export interface DegradedModeState {
  tenantId: string;
  degradedMode: boolean;
  reason?: string;
  updatedBy: string;
  updatedAt: string;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
}
