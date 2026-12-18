export const FEATURE_ID = "R22-F40" as const;
export const CONTRACT_TIER = "COL-23" as const;
export const CONTRACT_SCHEMA = "contracts.platform.sdk.p1_p8.v1" as const;
export const REBAC_SDK_PACKAGE = "@meridian/r22-rebac-sdk" as const;
export const STORAGE_MODEL = "fmgmake_platform_integration_bindings_f40" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.final_platform_integration.v1" as const;
export const PLATFORM_ID = "P1: Meridian Revenue OS" as const;
export const INTEGRATION_WAVE = "Wave 1 Q7-28" as const;
export const HOP_OVERHEAD_SLA_MS = 25 as const;

export const PEER_REPOS = ["R12", "R18", "R20", "R21", "R22", "R26", "R29"] as const;

export type PeerRepoId = (typeof PEER_REPOS)[number];

export const CREDIT_PLANS = ["meridian_growth_149", "meridian_scale_299", "enterprise_custom"] as const;

export type CreditPlanTier = (typeof CREDIT_PLANS)[number];

export type CircuitState = "closed" | "half_open" | "open";

export type PlatformOperatingMode = "p1_connected" | "standalone_l1_degraded";

export type ChaosFaultType = "peer_unreachable" | "latency_spike" | "p1_bus_unavailable";

export interface RebacActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface UnifiedOidcClaims {
  readonly sub: string;
  readonly tenantId: string;
  readonly iss: string;
  readonly aud: string;
  readonly exp: number;
  readonly roles: readonly string[];
  readonly rebacTuples: readonly string[];
  readonly sdkPackage: typeof REBAC_SDK_PACKAGE;
  readonly contractSchema: typeof CONTRACT_SCHEMA;
}

export interface PeerBindingRecord {
  readonly peerRepo: PeerRepoId;
  readonly tenantId: string;
  readonly boundAt: string;
  readonly lastHeartbeatAt: string;
  readonly healthy: boolean;
  readonly circuitState: CircuitState;
  readonly consecutiveFailures: number;
  readonly lastError?: string;
  readonly bindingDigest: string;
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: `com.meridian.r22.${string}`;
  readonly subject: string;
  readonly time: string;
  readonly tenantId: string;
  readonly targetPeer: PeerRepoId;
  readonly datacontenttype: "application/json";
  readonly data: Readonly<Record<string, unknown>>;
}

export interface RoutedCloudEventRecord {
  readonly event: CloudEventEnvelope;
  readonly deliveryStatus: "routed_p1_bus" | "buffered_l1_degraded" | "circuit_broken_fallback";
  readonly hopOverheadMs: number;
  readonly withinSla: boolean;
  readonly routedAt: string;
  readonly digest: string;
}

export interface HopOverheadSlaMetrics {
  readonly slaThresholdMs: typeof HOP_OVERHEAD_SLA_MS;
  readonly totalEvents: number;
  readonly withinSlaCount: number;
  readonly breachCount: number;
  readonly maxObservedMs: number;
  readonly avgObservedMs: number;
  readonly complianceRatio: number;
}

export interface CreditRolloverEntry {
  readonly entryId: string;
  readonly tenantId: string;
  readonly planTier: CreditPlanTier;
  readonly billingCycle: string;
  readonly l1AllocatedCredits: number;
  readonly l1UsedCredits: number;
  readonly l1RemainingCredits: number;
  readonly rolloverCapRatio: number;
  readonly l2RolledOverCredits: number;
  readonly syncStatus: "synced_to_p1_l2" | "held_in_l1_degraded";
  readonly recordedAt: string;
  readonly ledgerDigest: string;
}

export interface ChaosDrillResult {
  readonly drillId: string;
  readonly tenantId: string;
  readonly targetPeer: PeerRepoId;
  readonly faultType: ChaosFaultType;
  readonly circuitTripped: boolean;
  readonly resultingCircuitState: CircuitState;
  readonly isolatedInStandaloneL1: boolean;
  readonly unaffectedPeers: readonly PeerRepoId[];
  readonly executedAt: string;
  readonly drillDigest: string;
}

export interface BootstrapAdapterInput {
  readonly oidcToken: string;
  readonly peerRepos?: readonly PeerRepoId[];
  readonly planTier?: CreditPlanTier;
  readonly l1UsedCredits?: number;
  readonly billingCycle?: string;
}

export interface BootstrapAdapterResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly platform: typeof PLATFORM_ID;
  readonly wave: typeof INTEGRATION_WAVE;
  readonly mode: PlatformOperatingMode;
  readonly claims: UnifiedOidcClaims;
  readonly bindings: readonly PeerBindingRecord[];
  readonly rolloverEntry: CreditRolloverEntry;
  readonly aggregateDigest: string;
}

export interface RouteCloudEventInput {
  readonly eventId: string;
  readonly type: string;
  readonly subject: string;
  readonly targetPeer: PeerRepoId;
  readonly hopOverheadMs: number;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface ChaosDrillInput {
  readonly targetPeer: PeerRepoId;
  readonly faultType: ChaosFaultType;
  readonly simulatedLatencyMs?: number;
}

export interface SetDegradedModeInput {
  readonly enabled: boolean;
  readonly reason: string;
}

export interface PlatformIntegrationSnapshot {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractSchema: typeof CONTRACT_SCHEMA;
  readonly rebacSdk: typeof REBAC_SDK_PACKAGE;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly cloudEventType: typeof CLOUDEVENT_TYPE;
  readonly platform: typeof PLATFORM_ID;
  readonly wave: typeof INTEGRATION_WAVE;
  readonly tenantId: string;
  readonly mode: PlatformOperatingMode;
  readonly degradedReason: string | null;
  readonly bootstrapped: boolean;
  readonly claims: UnifiedOidcClaims | null;
  readonly bindings: readonly PeerBindingRecord[];
  readonly peerHealthSummary: {
    readonly totalBound: number;
    readonly healthyCount: number;
    readonly circuitOpenCount: number;
  };
  readonly hopOverheadSla: HopOverheadSlaMetrics;
  readonly rolloverLedger: readonly CreditRolloverEntry[];
  readonly recentEvents: readonly RoutedCloudEventRecord[];
  readonly chaosDrills: readonly ChaosDrillResult[];
  readonly aggregateDigest: string;
}

export interface UnbindPeerResult {
  readonly tenantId: string;
  readonly unboundPeer: PeerRepoId;
  readonly remainingBoundPeers: readonly PeerRepoId[];
  readonly aggregateDigest: string;
}
