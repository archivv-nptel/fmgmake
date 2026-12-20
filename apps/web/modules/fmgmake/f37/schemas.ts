import { z } from "zod";

export const BATCH8_CONTRACTS = {
  f36: {
    featureId: "R22-F36",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.active_active_multi_region_geo_replication.v1",
    routeSlug: "active-active-multi-region-geo-replication",
    tableName: "fmgmake_regional_shard_directory_f36",
    slaDesc: "< 80ms global P95 edge-to-region",
  },
  f37: {
    featureId: "R22-F37",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.cross_org_federated_sharing_data_marketplace.v1",
    routeSlug: "cross-org-federated-sharing-data-marketplace",
    tableName: "fmgmake_ecosystem_federation_links_f37",
    slaDesc: "< 50ms capability negotiation",
  },
  f38: {
    featureId: "R22-F38",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.standalone_web_application.v1",
    routeSlug: "standalone-web-application",
    tableName: "fmgmake_standalone_web_workspace_f38",
    slaDesc: "< 2-min guided onboarding, zero P1 dependency",
  },
  f39: {
    featureId: "R22-F39",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.standalone_desktop_application.v1",
    routeSlug: "standalone-desktop-application",
    tableName: "fmgmake_desktop_vault_sync_f39",
    slaDesc: "Tauri 2 SQLCipher encrypted offline kiosk sync",
  },
  f40: {
    featureId: "R22-F40",
    contractOwner: "Core-Unique",
    contractVersion: "internal.core.v1",
    cloudEventType: "com.meridian.r22.final_platform_integration.v1",
    routeSlug: "final-platform-integration",
    tableName: "fmgmake_platform_integration_claims_f40",
    slaDesc: "Verified OIDC/ReBAC claims federation with standalone independence",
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

const REGION_ENUM = z.enum(["us-east-1", "us-west-2", "eu-central-1", "ap-south-1", "ap-southeast-1"]);

export const f36MultiRegionInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  homeRegion: REGION_ENUM,
  replicaRegions: z.array(REGION_ENUM).min(1).max(4),
  geoDnsPolicy: z
    .enum(["latency_based", "residency_pinned", "active_active_quorum"])
    .default("active_active_quorum"),
  simulateReplicaDegraded: z.boolean().optional(),
});

export type F36MultiRegionInput = z.infer<typeof f36MultiRegionInputSchema>;

export const f37FederationInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  partnerOrgId: z.string().min(3).max(128),
  datasetSlug: z
    .string()
    .min(3)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9._-]{2,127}$/),
  requestedCapabilities: z
    .array(z.enum(["read:aggregates", "read:anonymized_rows", "subscribe:cloudevents", "export:parquet"]))
    .min(1)
    .max(4),
  eventSummary: z.string().min(3).max(240),
  simulatePartnerDegraded: z.boolean().optional(),
});

export type F37FederationInput = z.infer<typeof f37FederationInputSchema>;

export const f38StandaloneWebInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  workspaceSlug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  enabledRoutes: z
    .array(z.enum(["/surveys", "/insights", "/rebac", "/panels", "/settings"]))
    .min(1)
    .max(5),
  onboardingStepsCompleted: z.number().int().min(0).max(5).default(3),
  commandPaletteActions: z.array(z.string().min(2).max(80)).min(1).max(20),
  standaloneModeOnly: z.boolean().default(true),
});

export type F38StandaloneWebInput = z.infer<typeof f38StandaloneWebInputSchema>;

export const f39DesktopAppInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  kioskDeviceId: z.string().min(3).max(128),
  osPlatform: z.enum(["windows", "macos", "linux"]),
  kioskAutoResetSec: z.number().int().min(15).max(3600).default(120),
  vaultDeltaPayload: z.string().min(4).max(16_384),
  clientCursorSeq: z.number().int().min(0).default(0),
  simulateOfflineKiosk: z.boolean().optional(),
});

export type F39DesktopAppInput = z.infer<typeof f39DesktopAppInputSchema>;

export const f40PlatformIntegrationInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  targetPlatform: z.enum(["meridian-revenue-os", "standalone-only"]),
  sdkContractVersion: z.string().min(3).max(64).default("sdk.v1.frozen"),
  oidcIdToken: z.string().min(10).max(4_096),
  expectedIssuer: z.string().url().default("https://auth.meridian.local"),
  integratedRepos: z
    .array(z.enum(["R12", "R18", "R20", "R21", "R22", "R26", "R29"]))
    .min(1)
    .max(7),
  standalonePreserved: z.boolean().default(true),
  simulatePlatformDegraded: z.boolean().optional(),
});

export type F40PlatformIntegrationInput = z.infer<typeof f40PlatformIntegrationInputSchema>;
