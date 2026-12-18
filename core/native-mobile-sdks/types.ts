export const NATIVE_SDK_PLATFORMS = ["ios_swiftui", "android_compose"] as const;

export type NativeSdkPlatform = (typeof NATIVE_SDK_PLATFORMS)[number];

export const SHEET_PRESENTATION_STYLES = ["bottom_sheet", "modal_card", "inline_banner"] as const;

export type SheetPresentationStyle = (typeof SHEET_PRESENTATION_STYLES)[number];

export const MAX_MANIFEST_PAYLOAD_BYTES = 80 * 1024;
export const TARGET_FRAME_RATE_FPS = 60;
export const CRASH_FREE_SLO_PERCENT = 99.95;

export const MIN_SDK_VERSION = "1.0.0";

export const OS_COMPATIBILITY_MATRIX = {
  ios_swiftui: {
    minOsVersion: "15.0",
    minSdkVersion: "1.0.0",
    renderer: "SwiftUI",
  },
  android_compose: {
    minOsVersion: "8.0",
    minSdkVersion: "1.0.0",
    renderer: "JetpackCompose",
  },
} as const;

export interface R07TriggerBinding {
  readonly triggerId: string;
  readonly eventName: string;
  readonly delayMs: number;
  readonly cooldownHours: number;
  readonly maxImpressions: number;
}

export interface NativeSheetQuestion {
  readonly questionId: string;
  readonly prompt: string;
  readonly kind: "rating" | "single_choice" | "multi_choice" | "short_text" | "nps";
  readonly required: boolean;
  readonly options?: readonly string[];
}

export interface NativeSheetDescriptor {
  readonly presentationStyle: SheetPresentationStyle;
  readonly targetFrameRateFps: number;
  readonly supportsReducedMotion: boolean;
  readonly cornerRadiusDp: number;
  readonly accentColorHex: string;
  readonly dismissible: boolean;
  readonly questions: readonly NativeSheetQuestion[];
}

export interface RegisterSurveyManifestInput {
  readonly tenantId: string;
  readonly surveyId: string;
  readonly version: number;
  readonly title: string;
  readonly platforms: readonly NativeSdkPlatform[];
  readonly sheet: NativeSheetDescriptor;
  readonly r07Triggers: readonly R07TriggerBinding[];
  readonly active?: boolean;
}

export interface StoredSurveyManifest {
  readonly tenantId: string;
  readonly surveyId: string;
  readonly version: number;
  readonly title: string;
  readonly platforms: readonly NativeSdkPlatform[];
  readonly sheet: NativeSheetDescriptor;
  readonly r07Triggers: readonly R07TriggerBinding[];
  readonly active: boolean;
  readonly payloadBytes: number;
  readonly etag: string;
  readonly updatedAt: string;
}

export interface SdkHandshakeInput {
  readonly tenantId: string;
  readonly platform: NativeSdkPlatform;
  readonly sdkVersion: string;
  readonly osVersion: string;
  readonly ifNoneMatch?: string;
}

export interface SdkSyncConfig {
  readonly targetFrameRateFps: number;
  readonly maxOfflineBatchSize: number;
  readonly retryBackoffBaseMs: number;
  readonly maxPayloadBudgetBytes: number;
}

export interface SdkHandshakeResult {
  readonly tenantId: string;
  readonly platform: NativeSdkPlatform;
  readonly renderer: "SwiftUI" | "JetpackCompose";
  readonly sdkVersion: string;
  readonly osVersion: string;
  readonly etag: string;
  readonly notModified: boolean;
  readonly payloadBytes: number;
  readonly budgetBytes: number;
  readonly manifests: readonly StoredSurveyManifest[];
  readonly r07TriggerBindings: readonly (R07TriggerBinding & { readonly surveyId: string })[];
  readonly syncConfig: SdkSyncConfig;
}

export type OfflineAnswerValue = string | number | boolean | readonly string[];

export interface OfflineQueueItem {
  readonly clientEventId: string;
  readonly surveyId: string;
  readonly submittedAt: string;
  readonly triggerId?: string;
  readonly answers: Readonly<Record<string, OfflineAnswerValue>>;
}

export interface SyncOfflineQueueInput {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly platform: NativeSdkPlatform;
  readonly items: readonly OfflineQueueItem[];
}

export type OfflineAckStatus = "accepted" | "duplicate_suppressed" | "rejected";

export interface OfflineQueueItemAck {
  readonly clientEventId: string;
  readonly status: OfflineAckStatus;
  readonly reason?: string;
  readonly serverReceivedAt: string;
}

export interface SyncOfflineQueueResult {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly platform: NativeSdkPlatform;
  readonly totalProcessed: number;
  readonly acceptedCount: number;
  readonly duplicateCount: number;
  readonly rejectedCount: number;
  readonly acks: readonly OfflineQueueItemAck[];
}

export interface RecordTelemetryInput {
  readonly tenantId: string;
  readonly platform: NativeSdkPlatform;
  readonly osVersion: string;
  readonly sdkVersion: string;
  readonly sessions: number;
  readonly crashes: number;
}

export interface TelemetryBucketSummary {
  readonly platform: NativeSdkPlatform;
  readonly osVersion: string;
  readonly sdkVersion: string;
  readonly sessions: number;
  readonly crashes: number;
  readonly crashFreeRatePercent: number;
  readonly meetsSlo: boolean;
}

export interface SdkHealthReport {
  readonly tenantId: string;
  readonly sloTargetPercent: number;
  readonly totalSessions: number;
  readonly totalCrashes: number;
  readonly crashFreeRatePercent: number;
  readonly sloMarginPercent: number;
  readonly meetsSlo: boolean;
  readonly activeManifestCount: number;
  readonly ingestedOfflineResponses: number;
  readonly breakdown: readonly TelemetryBucketSummary[];
}

export type NativeMobileSdkErrorCode =
  | "INVALID_INPUT"
  | "UNSUPPORTED_PLATFORM"
  | "UNSUPPORTED_SDK_VERSION"
  | "UNSUPPORTED_OS_VERSION"
  | "PAYLOAD_BUDGET_EXCEEDED";

export class NativeMobileSdkError extends Error {
  readonly code: NativeMobileSdkErrorCode;
  readonly statusCode: number;

  constructor(code: NativeMobileSdkErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "NativeMobileSdkError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
