import {
  DesktopServiceError,
  StandaloneDesktopService,
  computeFnv1aDigest,
  computeReleaseSignatureDigest,
  evaluateRuntimeSla,
} from "./service";
import {
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_TIER,
  FEATURE_ID,
  SLA_THRESHOLDS,
  STORAGE_MODEL,
} from "./types";

export {
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_TIER,
  DesktopServiceError,
  FEATURE_ID,
  SLA_THRESHOLDS,
  STORAGE_MODEL,
  StandaloneDesktopService,
  computeFnv1aDigest,
  computeReleaseSignatureDigest,
  evaluateRuntimeSla,
};

export type {
  ActorContext,
  DegradedModeState,
  DesktopCloudEvent,
  DesktopKioskDevice,
  DesktopOverviewSnapshot,
  DesktopPlatform,
  DesktopServiceErrorCode,
  DeviceStatus,
  EnrollDeviceInput,
  KioskDeploymentRole,
  KioskOperatingMode,
  ReleaseUpdateManifest,
  ReleaseVerificationResult,
  RuntimeSlaMetrics,
  SetDegradedModeInput,
  SlaTelemetrySummary,
  SqlCipherVaultMetadata,
  SyncVaultCheckpointInput,
  UpdateChannel,
  VerifyReleaseInput,
  WhisperQueueState,
} from "./types";

export function createStandaloneDesktopService(): StandaloneDesktopService {
  return new StandaloneDesktopService();
}

export const standaloneDesktopService = createStandaloneDesktopService();
