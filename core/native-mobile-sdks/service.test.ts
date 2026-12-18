import { describe, expect, test } from "vitest";
import {
  CRASH_FREE_SLO_PERCENT,
  MAX_MANIFEST_PAYLOAD_BYTES,
  NativeMobileSdkError,
  NativeMobileSdksService,
  type RegisterSurveyManifestInput,
} from "./index";

function createSampleManifest(
  overrides: Partial<RegisterSurveyManifestInput> = {}
): RegisterSurveyManifestInput {
  return {
    tenantId: "tenant-alpha",
    surveyId: "survey-nps-01",
    version: 1,
    title: "Post-Checkout NPS",
    platforms: ["ios_swiftui", "android_compose"],
    sheet: {
      presentationStyle: "bottom_sheet",
      targetFrameRateFps: 60,
      supportsReducedMotion: true,
      cornerRadiusDp: 16,
      accentColorHex: "#1A73E8",
      dismissible: true,
      questions: [
        {
          questionId: "q1",
          prompt: "How likely are you to recommend our app?",
          kind: "nps",
          required: true,
        },
      ],
    },
    r07Triggers: [
      {
        triggerId: "trig-checkout-complete",
        eventName: "checkout_completed",
        delayMs: 1200,
        cooldownHours: 72,
        maxImpressions: 2,
      },
    ],
    ...overrides,
  };
}

describe("NativeMobileSdksService", () => {
  test("handshakes iOS SwiftUI and Android Compose SDKs with deterministic FNV-1a ETag and 304 notModified support", () => {
    const service = new NativeMobileSdksService();
    service.registerSurveyManifest(createSampleManifest());

    const iosHandshake = service.handshakeSdk({
      tenantId: "tenant-alpha",
      platform: "ios_swiftui",
      sdkVersion: "1.4.2",
      osVersion: "17.5",
    });

    expect(iosHandshake.renderer).toBe("SwiftUI");
    expect(iosHandshake.etag).toMatch(/^W\/"fnv1a-[0-9a-f]{8}"$/);
    expect(iosHandshake.notModified).toBe(false);
    expect(iosHandshake.payloadBytes).toBeLessThanOrEqual(MAX_MANIFEST_PAYLOAD_BYTES);
    expect(iosHandshake.manifests).toHaveLength(1);
    expect(iosHandshake.r07TriggerBindings).toHaveLength(1);
    expect(iosHandshake.r07TriggerBindings[0]?.triggerId).toBe("trig-checkout-complete");

    const cachedHandshake = service.handshakeSdk({
      tenantId: "tenant-alpha",
      platform: "ios_swiftui",
      sdkVersion: "1.4.2",
      osVersion: "17.5",
      ifNoneMatch: iosHandshake.etag,
    });

    expect(cachedHandshake.notModified).toBe(true);
    expect(cachedHandshake.etag).toBe(iosHandshake.etag);
    expect(cachedHandshake.manifests).toHaveLength(0);
    expect(cachedHandshake.r07TriggerBindings).toHaveLength(0);
  });

  test("rejects incompatible OS versions and SDK versions against the compatibility matrix", () => {
    const service = new NativeMobileSdksService();

    expect(() =>
      service.handshakeSdk({
        tenantId: "tenant-alpha",
        platform: "ios_swiftui",
        sdkVersion: "1.2.0",
        osVersion: "14.8",
      })
    ).toThrow(NativeMobileSdkError);

    expect(() =>
      service.handshakeSdk({
        tenantId: "tenant-alpha",
        platform: "android_compose",
        sdkVersion: "0.9.5",
        osVersion: "14.0",
      })
    ).toThrow(NativeMobileSdkError);
  });

  test("enforces the 80KB serialized manifest payload budget", () => {
    const service = new NativeMobileSdksService();
    const oversizedQuestions = Array.from({ length: 180 }, (_, index) => ({
      questionId: `q-${index}`,
      prompt: `Detailed question prompt ${index} ${"x".repeat(520)}`,
      kind: "short_text" as const,
      required: false,
    }));

    expect(() =>
      service.registerSurveyManifest(
        createSampleManifest({
          surveyId: "survey-oversized",
          sheet: {
            presentationStyle: "modal_card",
            targetFrameRateFps: 60,
            supportsReducedMotion: true,
            cornerRadiusDp: 12,
            accentColorHex: "#111111",
            dismissible: true,
            questions: oversizedQuestions,
          },
        })
      )
    ).toThrow(/exceeds 81920 byte budget/);
  });

  test("ingests offline queue batches idempotently with duplicate suppression and missing-survey rejection", () => {
    const service = new NativeMobileSdksService();
    service.registerSurveyManifest(createSampleManifest());

    const firstSync = service.syncOfflineQueue({
      tenantId: "tenant-alpha",
      deviceId: "device-ios-99",
      platform: "ios_swiftui",
      items: [
        {
          clientEventId: "evt-001",
          surveyId: "survey-nps-01",
          submittedAt: "2026-12-18T10:00:00Z",
          answers: { q1: 9 },
        },
        {
          clientEventId: "evt-001",
          surveyId: "survey-nps-01",
          submittedAt: "2026-12-18T10:00:05Z",
          answers: { q1: 9 },
        },
        {
          clientEventId: "evt-002",
          surveyId: "survey-unknown",
          submittedAt: "2026-12-18T10:01:00Z",
          answers: { q1: 7 },
        },
      ],
    });

    expect(firstSync.totalProcessed).toBe(3);
    expect(firstSync.acceptedCount).toBe(1);
    expect(firstSync.duplicateCount).toBe(1);
    expect(firstSync.rejectedCount).toBe(1);
    expect(firstSync.acks[0]?.status).toBe("accepted");
    expect(firstSync.acks[1]?.status).toBe("duplicate_suppressed");
    expect(firstSync.acks[2]?.status).toBe("rejected");
    expect(firstSync.acks[2]?.reason).toBe("SURVEY_NOT_FOUND");
  });

  test("aggregates crash-free telemetry per platform and OS against the 99.95% SLO", () => {
    const service = new NativeMobileSdksService();

    service.recordTelemetry({
      tenantId: "tenant-alpha",
      platform: "ios_swiftui",
      osVersion: "18.0",
      sdkVersion: "1.5.0",
      sessions: 10000,
      crashes: 2,
    });
    service.recordTelemetry({
      tenantId: "tenant-alpha",
      platform: "android_compose",
      osVersion: "14.0",
      sdkVersion: "1.5.0",
      sessions: 10000,
      crashes: 12,
    });

    const overall = service.getSdkHealth("tenant-alpha");
    expect(overall.sloTargetPercent).toBe(CRASH_FREE_SLO_PERCENT);
    expect(overall.totalSessions).toBe(20000);
    expect(overall.totalCrashes).toBe(14);
    expect(overall.crashFreeRatePercent).toBe(99.93);
    expect(overall.meetsSlo).toBe(false);
    expect(overall.breakdown).toHaveLength(2);

    const iosOnly = service.getSdkHealth("tenant-alpha", "ios_swiftui");
    expect(iosOnly.crashFreeRatePercent).toBe(99.98);
    expect(iosOnly.meetsSlo).toBe(true);
  });

  test("enforces strict tenant isolation across manifests, offline sync, and telemetry health", () => {
    const service = new NativeMobileSdksService();
    service.registerSurveyManifest(createSampleManifest({ tenantId: "tenant-a", surveyId: "s-1" }));
    service.registerSurveyManifest(createSampleManifest({ tenantId: "tenant-b", surveyId: "s-2" }));

    service.recordTelemetry({
      tenantId: "tenant-a",
      platform: "ios_swiftui",
      osVersion: "17.4",
      sdkVersion: "1.3.0",
      sessions: 5000,
      crashes: 0,
    });

    const syncB = service.syncOfflineQueue({
      tenantId: "tenant-b",
      deviceId: "dev-b",
      platform: "android_compose",
      items: [
        {
          clientEventId: "shared-evt-id",
          surveyId: "s-1",
          submittedAt: "2026-12-18T11:00:00Z",
          answers: { q1: 10 },
        },
      ],
    });

    expect(syncB.rejectedCount).toBe(1);
    expect(syncB.acks[0]?.reason).toBe("SURVEY_NOT_FOUND");

    const handshakeB = service.handshakeSdk({
      tenantId: "tenant-b",
      platform: "android_compose",
      sdkVersion: "1.3.0",
      osVersion: "13.0",
    });
    expect(handshakeB.manifests.map((m) => m.surveyId)).toEqual(["s-2"]);

    const healthB = service.getSdkHealth("tenant-b");
    expect(healthB.totalSessions).toBe(0);
    expect(healthB.activeManifestCount).toBe(1);
  });
});
