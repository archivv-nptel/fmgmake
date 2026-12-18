import {
  CRASH_FREE_SLO_PERCENT,
  MAX_MANIFEST_PAYLOAD_BYTES,
  NATIVE_SDK_PLATFORMS,
  NativeMobileSdkError,
  type NativeSdkPlatform,
  OS_COMPATIBILITY_MATRIX,
  type OfflineQueueItem,
  type OfflineQueueItemAck,
  type R07TriggerBinding,
  type RecordTelemetryInput,
  type RegisterSurveyManifestInput,
  SHEET_PRESENTATION_STYLES,
  type SdkHandshakeInput,
  type SdkHandshakeResult,
  type SdkHealthReport,
  type StoredSurveyManifest,
  type SyncOfflineQueueInput,
  type SyncOfflineQueueResult,
  TARGET_FRAME_RATE_FPS,
  type TelemetryBucketSummary,
} from "./types";

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;

const DEFAULT_SYNC_CONFIG = {
  targetFrameRateFps: TARGET_FRAME_RATE_FPS,
  maxOfflineBatchSize: 50,
  retryBackoffBaseMs: 1500,
  maxPayloadBudgetBytes: MAX_MANIFEST_PAYLOAD_BYTES,
} as const;

interface TelemetryCounter {
  platform: NativeSdkPlatform;
  osVersion: string;
  sdkVersion: string;
  sessions: number;
  crashes: number;
}

interface TenantState {
  manifests: Map<string, StoredSurveyManifest>;
  ingestedEventIds: Set<string>;
  telemetryBuckets: Map<string, TelemetryCounter>;
}

export function computeFnv1aEtag(payload: string): string {
  const bytes = new TextEncoder().encode(payload);
  let hash = FNV1A_OFFSET_BASIS;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, FNV1A_PRIME);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, "0");
  return `W/"fnv1a-${hex}"`;
}

export function measureUtf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function isNativeSdkPlatform(value: string): value is NativeSdkPlatform {
  return (NATIVE_SDK_PLATFORMS as readonly string[]).includes(value);
}

function parseVersionParts(version: string): readonly [number, number, number] | null {
  const trimmed = version.trim();
  if (!/^\d+(\.\d+){1,2}$/.test(trimmed)) {
    return null;
  }
  const segments = trimmed.split(".").map((segment) => Number.parseInt(segment, 10));
  const major = segments[0];
  const minor = segments[1] ?? 0;
  const patch = segments[2] ?? 0;
  if (major === undefined || Number.isNaN(major) || Number.isNaN(minor) || Number.isNaN(patch)) {
    return null;
  }
  return [major, minor, patch] as const;
}

function compareVersions(current: string, minimum: string): number {
  const left = parseVersionParts(current);
  const right = parseVersionParts(minimum);
  if (!left || !right) {
    return -1;
  }
  if (left[0] !== right[0]) {
    return left[0] - right[0];
  }
  if (left[1] !== right[1]) {
    return left[1] - right[1];
  }
  return left[2] - right[2];
}

function assertNonEmptyString(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new NativeMobileSdkError("INVALID_INPUT", `${fieldName} is required`, 400);
  }
  return trimmed;
}

function assertValidPlatform(platform: string): NativeSdkPlatform {
  if (!isNativeSdkPlatform(platform)) {
    throw new NativeMobileSdkError(
      "UNSUPPORTED_PLATFORM",
      `Unsupported platform: ${platform}. Expected ios_swiftui or android_compose.`,
      400
    );
  }
  return platform;
}

function validateVersionCompatibility(
  platform: NativeSdkPlatform,
  sdkVersion: string,
  osVersion: string
): void {
  const matrix = OS_COMPATIBILITY_MATRIX[platform];
  if (!parseVersionParts(sdkVersion) || compareVersions(sdkVersion, matrix.minSdkVersion) < 0) {
    throw new NativeMobileSdkError(
      "UNSUPPORTED_SDK_VERSION",
      `SDK version ${sdkVersion} is below minimum ${matrix.minSdkVersion} for ${platform}.`,
      400
    );
  }
  if (!parseVersionParts(osVersion) || compareVersions(osVersion, matrix.minOsVersion) < 0) {
    throw new NativeMobileSdkError(
      "UNSUPPORTED_OS_VERSION",
      `OS version ${osVersion} is below minimum ${matrix.minOsVersion} for ${platform}.`,
      400
    );
  }
}

function validateManifestInput(input: RegisterSurveyManifestInput): void {
  assertNonEmptyString(input.tenantId, "tenantId");
  assertNonEmptyString(input.surveyId, "surveyId");
  assertNonEmptyString(input.title, "title");
  if (!Number.isInteger(input.version) || input.version < 1) {
    throw new NativeMobileSdkError("INVALID_INPUT", "version must be a positive integer", 400);
  }
  if (input.platforms.length === 0) {
    throw new NativeMobileSdkError("INVALID_INPUT", "At least one platform is required", 400);
  }
  for (const platform of input.platforms) {
    assertValidPlatform(platform);
  }
  if (!(SHEET_PRESENTATION_STYLES as readonly string[]).includes(input.sheet.presentationStyle)) {
    throw new NativeMobileSdkError("INVALID_INPUT", "Invalid sheet presentationStyle", 400);
  }
  if (input.sheet.targetFrameRateFps < TARGET_FRAME_RATE_FPS) {
    throw new NativeMobileSdkError(
      "INVALID_INPUT",
      `targetFrameRateFps must be at least ${TARGET_FRAME_RATE_FPS}`,
      400
    );
  }
}

function computeCrashFreeRate(sessions: number, crashes: number): number {
  if (sessions <= 0) {
    return 100;
  }
  const safeCrashes = Math.min(crashes, sessions);
  const rawRate = ((sessions - safeCrashes) / sessions) * 100;
  return Number(rawRate.toFixed(4));
}

function collectTriggerBindings(
  manifests: readonly StoredSurveyManifest[]
): readonly (R07TriggerBinding & { readonly surveyId: string })[] {
  const bindings: (R07TriggerBinding & { readonly surveyId: string })[] = [];
  for (const manifest of manifests) {
    for (const trigger of manifest.r07Triggers) {
      bindings.push({
        ...trigger,
        surveyId: manifest.surveyId,
      });
    }
  }
  return bindings.toSorted((a, b) => a.triggerId.localeCompare(b.triggerId));
}

export class NativeMobileSdksService {
  private readonly tenants = new Map<string, TenantState>();

  private getOrCreateTenant(tenantId: string): TenantState {
    const existing = this.tenants.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantState = {
      manifests: new Map<string, StoredSurveyManifest>(),
      ingestedEventIds: new Set<string>(),
      telemetryBuckets: new Map<string, TelemetryCounter>(),
    };
    this.tenants.set(tenantId, created);
    return created;
  }

  registerSurveyManifest(input: RegisterSurveyManifestInput): StoredSurveyManifest {
    validateManifestInput(input);
    const tenantId = input.tenantId.trim();
    const surveyId = input.surveyId.trim();
    const active = input.active ?? true;
    const canonicalBody = {
      tenantId,
      surveyId,
      version: input.version,
      title: input.title.trim(),
      platforms: input.platforms.toSorted((a, b) => a.localeCompare(b)),
      sheet: input.sheet,
      r07Triggers: input.r07Triggers.toSorted((a, b) => a.triggerId.localeCompare(b.triggerId)),
      active,
    };
    const serialized = JSON.stringify(canonicalBody);
    const payloadBytes = new TextEncoder().encode(serialized).byteLength;
    if (payloadBytes > MAX_MANIFEST_PAYLOAD_BYTES) {
      throw new NativeMobileSdkError(
        "PAYLOAD_BUDGET_EXCEEDED",
        `Manifest payload ${payloadBytes} bytes exceeds ${MAX_MANIFEST_PAYLOAD_BYTES} byte budget.`,
        413
      );
    }
    const stored: StoredSurveyManifest = {
      ...canonicalBody,
      payloadBytes,
      etag: computeFnv1aEtag(serialized),
      updatedAt: new Date().toISOString(),
    };
    this.getOrCreateTenant(tenantId).manifests.set(surveyId, stored);
    return stored;
  }

  handshakeSdk(input: SdkHandshakeInput): SdkHandshakeResult {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const platform = assertValidPlatform(input.platform);
    validateVersionCompatibility(platform, input.sdkVersion, input.osVersion);

    const tenant = this.tenants.get(tenantId);
    const allManifests = tenant ? Array.from(tenant.manifests.values()) : [];
    const matchingManifests = allManifests
      .filter((manifest) => manifest.active && manifest.platforms.includes(platform))
      .toSorted((a, b) => a.surveyId.localeCompare(b.surveyId));

    const r07TriggerBindings = collectTriggerBindings(matchingManifests);
    const wireBundle = {
      tenantId,
      platform,
      manifests: matchingManifests,
      r07TriggerBindings,
      syncConfig: DEFAULT_SYNC_CONFIG,
    };
    const serializedBundle = JSON.stringify(wireBundle);
    const payloadBytes = new TextEncoder().encode(serializedBundle).byteLength;
    if (payloadBytes > MAX_MANIFEST_PAYLOAD_BYTES) {
      throw new NativeMobileSdkError(
        "PAYLOAD_BUDGET_EXCEEDED",
        `Handshake bundle ${payloadBytes} bytes exceeds ${MAX_MANIFEST_PAYLOAD_BYTES} byte budget.`,
        413
      );
    }

    const etag = computeFnv1aEtag(serializedBundle);
    const notModified = Boolean(input.ifNoneMatch && input.ifNoneMatch.trim() === etag);
    const renderer = OS_COMPATIBILITY_MATRIX[platform].renderer;

    return {
      tenantId,
      platform,
      renderer,
      sdkVersion: input.sdkVersion.trim(),
      osVersion: input.osVersion.trim(),
      etag,
      notModified,
      payloadBytes,
      budgetBytes: MAX_MANIFEST_PAYLOAD_BYTES,
      manifests: notModified ? [] : matchingManifests,
      r07TriggerBindings: notModified ? [] : r07TriggerBindings,
      syncConfig: DEFAULT_SYNC_CONFIG,
    };
  }

  private processOfflineItem(
    tenant: TenantState,
    item: OfflineQueueItem,
    receivedAt: string
  ): OfflineQueueItemAck {
    const clientEventId = item.clientEventId.trim();
    if (clientEventId.length === 0) {
      return {
        clientEventId: item.clientEventId,
        status: "rejected",
        reason: "MISSING_CLIENT_EVENT_ID",
        serverReceivedAt: receivedAt,
      };
    }
    if (tenant.ingestedEventIds.has(clientEventId)) {
      return {
        clientEventId,
        status: "duplicate_suppressed",
        serverReceivedAt: receivedAt,
      };
    }
    if (!tenant.manifests.has(item.surveyId.trim())) {
      return {
        clientEventId,
        status: "rejected",
        reason: "SURVEY_NOT_FOUND",
        serverReceivedAt: receivedAt,
      };
    }
    tenant.ingestedEventIds.add(clientEventId);
    return {
      clientEventId,
      status: "accepted",
      serverReceivedAt: receivedAt,
    };
  }

  syncOfflineQueue(input: SyncOfflineQueueInput): SyncOfflineQueueResult {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const deviceId = assertNonEmptyString(input.deviceId, "deviceId");
    const platform = assertValidPlatform(input.platform);
    const tenant = this.getOrCreateTenant(tenantId);
    const receivedAt = new Date().toISOString();

    const acks: OfflineQueueItemAck[] = [];
    let acceptedCount = 0;
    let duplicateCount = 0;
    let rejectedCount = 0;

    for (const item of input.items) {
      const ack = this.processOfflineItem(tenant, item, receivedAt);
      acks.push(ack);
      if (ack.status === "accepted") {
        acceptedCount += 1;
      } else if (ack.status === "duplicate_suppressed") {
        duplicateCount += 1;
      } else {
        rejectedCount += 1;
      }
    }

    return {
      tenantId,
      deviceId,
      platform,
      totalProcessed: acks.length,
      acceptedCount,
      duplicateCount,
      rejectedCount,
      acks,
    };
  }

  recordTelemetry(input: RecordTelemetryInput): TelemetryBucketSummary {
    const tenantId = assertNonEmptyString(input.tenantId, "tenantId");
    const platform = assertValidPlatform(input.platform);
    const osVersion = assertNonEmptyString(input.osVersion, "osVersion");
    const sdkVersion = assertNonEmptyString(input.sdkVersion, "sdkVersion");

    if (!Number.isInteger(input.sessions) || input.sessions < 0) {
      throw new NativeMobileSdkError("INVALID_INPUT", "sessions must be a non-negative integer", 400);
    }
    if (!Number.isInteger(input.crashes) || input.crashes < 0 || input.crashes > input.sessions) {
      throw new NativeMobileSdkError(
        "INVALID_INPUT",
        "crashes must be a non-negative integer not exceeding sessions",
        400
      );
    }

    const tenant = this.getOrCreateTenant(tenantId);
    const bucketKey = `${platform}|${osVersion}|${sdkVersion}`;
    const existing = tenant.telemetryBuckets.get(bucketKey);
    const updated: TelemetryCounter = existing
      ? {
          ...existing,
          sessions: existing.sessions + input.sessions,
          crashes: existing.crashes + input.crashes,
        }
      : {
          platform,
          osVersion,
          sdkVersion,
          sessions: input.sessions,
          crashes: input.crashes,
        };
    tenant.telemetryBuckets.set(bucketKey, updated);

    const crashFreeRatePercent = computeCrashFreeRate(updated.sessions, updated.crashes);
    return {
      platform: updated.platform,
      osVersion: updated.osVersion,
      sdkVersion: updated.sdkVersion,
      sessions: updated.sessions,
      crashes: updated.crashes,
      crashFreeRatePercent,
      meetsSlo: crashFreeRatePercent >= CRASH_FREE_SLO_PERCENT,
    };
  }

  getSdkHealth(tenantIdInput: string, platformFilter?: NativeSdkPlatform): SdkHealthReport {
    const tenantId = assertNonEmptyString(tenantIdInput, "tenantId");
    if (platformFilter) {
      assertValidPlatform(platformFilter);
    }
    const tenant = this.tenants.get(tenantId);
    const buckets = tenant ? Array.from(tenant.telemetryBuckets.values()) : [];
    const filtered = platformFilter
      ? buckets.filter((bucket) => bucket.platform === platformFilter)
      : buckets;

    let totalSessions = 0;
    let totalCrashes = 0;
    const breakdown: TelemetryBucketSummary[] = [];

    for (const bucket of filtered) {
      totalSessions += bucket.sessions;
      totalCrashes += bucket.crashes;
      const rate = computeCrashFreeRate(bucket.sessions, bucket.crashes);
      breakdown.push({
        platform: bucket.platform,
        osVersion: bucket.osVersion,
        sdkVersion: bucket.sdkVersion,
        sessions: bucket.sessions,
        crashes: bucket.crashes,
        crashFreeRatePercent: rate,
        meetsSlo: rate >= CRASH_FREE_SLO_PERCENT,
      });
    }

    const sortedBreakdown = breakdown.toSorted((a, b) => {
      const platformCmp = a.platform.localeCompare(b.platform);
      if (platformCmp !== 0) {
        return platformCmp;
      }
      return a.osVersion.localeCompare(b.osVersion);
    });

    const crashFreeRatePercent = computeCrashFreeRate(totalSessions, totalCrashes);
    const sloMarginPercent = Number((crashFreeRatePercent - CRASH_FREE_SLO_PERCENT).toFixed(4));
    const activeManifestCount = tenant
      ? Array.from(tenant.manifests.values()).filter((manifest) => manifest.active).length
      : 0;

    return {
      tenantId,
      sloTargetPercent: CRASH_FREE_SLO_PERCENT,
      totalSessions,
      totalCrashes,
      crashFreeRatePercent,
      sloMarginPercent,
      meetsSlo: crashFreeRatePercent >= CRASH_FREE_SLO_PERCENT,
      activeManifestCount,
      ingestedOfflineResponses: tenant ? tenant.ingestedEventIds.size : 0,
      breakdown: sortedBreakdown,
    };
  }
}
