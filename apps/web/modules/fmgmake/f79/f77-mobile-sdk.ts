import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import type { MobileSdkReleaseRecord } from "./prisma-repositories";
import type { MobileSdkReleaseCreateInput } from "./schemas";

export interface MobileSdkCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f77.mobile_sdk.verified";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly releaseKey: string;
    readonly platform: "ios_swift" | "android_kotlin";
    readonly sdkVersion: string;
    readonly bundleSizeKb: number;
    readonly crashFreeRate: number;
    readonly budgetPassed: boolean;
  };
}

export interface MobileSdkEvaluationResult {
  readonly recordData: Omit<MobileSdkReleaseRecord, "id" | "createdAt" | "updatedAt">;
  readonly sdkPackagePath: string;
  readonly event: MobileSdkCloudEvent;
}

const MAX_BUNDLE_SIZE_KB = 80;
const MIN_CRASH_FREE_RATE = 99.95;

export async function evaluateMobileSdkRelease(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly signingKey: string;
  readonly input: MobileSdkReleaseCreateInput;
}): Promise<MobileSdkEvaluationResult> {
  const budgetPassed =
    params.input.bundleSizeKb <= MAX_BUNDLE_SIZE_KB &&
    params.input.crashFreeRate >= MIN_CRASH_FREE_RATE &&
    params.input.offlineQueueEnabled;

  const derivedKey = await derivePurposeKeyHex(params.signingKey, "hmac-signing");
  const canonical = JSON.stringify({
    tenantId: params.tenantId,
    releaseKey: params.input.releaseKey,
    platform: params.input.platform,
    sdkVersion: params.input.sdkVersion,
    bundleSizeKb: params.input.bundleSizeKb,
    crashFreeRate: params.input.crashFreeRate,
    offlineQueueEnabled: params.input.offlineQueueEnabled,
    budgetPassed,
  });
  const releaseSignatureHmac = await signHmacSha256(derivedKey, canonical);
  const sdkPackagePath =
    params.input.platform === "ios_swift"
      ? "packages/mobile-sdks/ios-swift/Package.swift"
      : "packages/mobile-sdks/android-kotlin/build.gradle.kts";

  return {
    recordData: {
      tenantId: params.tenantId,
      releaseKey: params.input.releaseKey,
      platform: params.input.platform,
      sdkVersion: params.input.sdkVersion,
      bundleSizeKb: params.input.bundleSizeKb,
      crashFreeRate: params.input.crashFreeRate,
      offlineQueueEnabled: params.input.offlineQueueEnabled,
      budgetPassed,
      releaseSignatureHmac,
      degraded: !budgetPassed,
      createdBy: params.actorId,
    },
    sdkPackagePath,
    event: {
      specversion: "1.0",
      id: `f77-${releaseSignatureHmac.slice(0, 16)}`,
      source: "/api/v2/fmgmake/native-mobile-in-app-sdks-swift-kotlin",
      type: "fmgmake.r22.f77.mobile_sdk.verified",
      time: new Date().toISOString(),
      subject: params.input.releaseKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        releaseKey: params.input.releaseKey,
        platform: params.input.platform,
        sdkVersion: params.input.sdkVersion,
        bundleSizeKb: params.input.bundleSizeKb,
        crashFreeRate: params.input.crashFreeRate,
        budgetPassed,
      },
    },
  };
}
