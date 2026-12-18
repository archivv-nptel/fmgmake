export const FEATURE_ID = "R22-F39" as const;
export const CONTRACT_TIER = "COL-22" as const;
export const CONTRACT_ID = "contracts.desktop.shell.v1" as const;
export const STORAGE_MODEL = "fmgmake_desktop_kiosk_devices_f39" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.standalone_desktop_application.v1" as const;

export const SLA_THRESHOLDS = {
  maxColdLaunchMs: 1500,
  maxIdleRamMb: 180,
} as const;

export type DesktopPlatform = "win11" | "macos14" | "ubuntu24";

export type UpdateChannel = "stable" | "canary" | "airgapped";

export type KioskDeploymentRole = "field_research" | "clinical_kiosk";

export type KioskOperatingMode = "online_sync" | "strict_offline_kiosk_vault";

export type DeviceStatus = "active" | "degraded_offline" | "decommissioned";

export type DesktopServiceErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface SqlCipherVaultMetadata {
  readonly ownershipTag: "OWN-19";
  readonly keyId: string;
  readonly cipherSuite: "AES-256-CBC-HMAC-SHA512";
  readonly rotationEpoch: number;
  readonly keyRotationDays: number;
  readonly lastRotatedAt: string;
  readonly nextRotationDueAt: string;
  readonly vaultChecksum: string;
}

export interface WhisperQueueState {
  readonly pipelineTag: "R10";
  readonly whisperModel: string;
  readonly pendingRecordings: number;
  readonly processedRecordings: number;
  readonly failedRecordings: number;
  readonly queuedAudioSeconds: number;
  readonly lastSyncCheckpointAt: string | null;
}

export interface RuntimeSlaMetrics {
  readonly coldLaunchMs: number;
  readonly idleRamMb: number;
  readonly slaCompliant: boolean;
  readonly violations: readonly string[];
}

export interface DesktopKioskDevice {
  readonly deviceId: string;
  readonly tenantId: string;
  readonly label: string;
  readonly platform: DesktopPlatform;
  readonly tauriVersion: string;
  readonly appVersion: string;
  readonly updateChannel: UpdateChannel;
  readonly deploymentRole: KioskDeploymentRole;
  readonly operatingMode: KioskOperatingMode;
  readonly status: DeviceStatus;
  readonly enrolledBy: string;
  readonly enrolledAt: string;
  readonly updatedAt: string;
  readonly sqlCipherVault: SqlCipherVaultMetadata;
  readonly whisperQueue: WhisperQueueState;
  readonly runtimeSla: RuntimeSlaMetrics;
}

export interface ReleaseUpdateManifest {
  readonly releaseId: string;
  readonly platform: DesktopPlatform;
  readonly channel: UpdateChannel;
  readonly version: string;
  readonly artifactUrl: string;
  readonly signingAuthority: string;
  readonly notarized: boolean;
  readonly publishedAt: string;
  readonly signatureDigest: string;
}

export interface ReleaseVerificationResult {
  readonly verified: boolean;
  readonly platform: DesktopPlatform;
  readonly channel: UpdateChannel;
  readonly version: string;
  readonly expectedDigest: string;
  readonly providedDigest: string;
  readonly notarized: boolean;
  readonly offlineFallbackBlocked: boolean;
  readonly reasons: readonly string[];
  readonly verifiedAt: string;
}

export interface DegradedModeState {
  readonly policyTag: "SES-2";
  readonly tenantId: string;
  readonly enabled: boolean;
  readonly mode: KioskOperatingMode;
  readonly reason: string | null;
  readonly updatedBy: string | null;
  readonly updatedAt: string;
}

export interface SlaTelemetrySummary {
  readonly totalActiveDevices: number;
  readonly compliantDevices: number;
  readonly nonCompliantDevices: number;
  readonly averageColdLaunchMs: number;
  readonly maxColdLaunchMs: number;
  readonly averageIdleRamMb: number;
  readonly maxIdleRamMb: number;
  readonly thresholds: typeof SLA_THRESHOLDS;
}

export interface DesktopCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly source: string;
  readonly subject: string;
  readonly time: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface EnrollDeviceInput {
  readonly deviceId?: string;
  readonly label: string;
  readonly platform: DesktopPlatform;
  readonly tauriVersion?: string;
  readonly appVersion: string;
  readonly updateChannel: UpdateChannel;
  readonly deploymentRole: KioskDeploymentRole;
  readonly coldLaunchMs: number;
  readonly idleRamMb: number;
  readonly keyRotationDays?: number;
  readonly whisperModel?: string;
  readonly pendingRecordings?: number;
  readonly queuedAudioSeconds?: number;
}

export interface VerifyReleaseInput {
  readonly platform: DesktopPlatform;
  readonly channel: UpdateChannel;
  readonly version: string;
  readonly signatureDigest: string;
  readonly notarized: boolean;
}

export interface SyncVaultCheckpointInput {
  readonly deviceId: string;
  readonly rotateVaultKey?: boolean;
  readonly processedRecordingsDelta?: number;
  readonly failedRecordingsDelta?: number;
  readonly pendingRecordings?: number;
  readonly queuedAudioSeconds?: number;
  readonly coldLaunchMs?: number;
  readonly idleRamMb?: number;
}

export interface SetDegradedModeInput {
  readonly enabled: boolean;
  readonly reason: string;
}

export interface DesktopOverviewSnapshot {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly contractId: typeof CONTRACT_ID;
  readonly storageModel: typeof STORAGE_MODEL;
  readonly tenantId: string;
  readonly degradedMode: DegradedModeState;
  readonly devices: readonly DesktopKioskDevice[];
  readonly updateManifests: readonly ReleaseUpdateManifest[];
  readonly slaTelemetry: SlaTelemetrySummary;
}
