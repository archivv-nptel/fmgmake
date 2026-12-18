import { describe, expect, test } from "vitest";
import { NativeMobileSdksService } from "../../../../../../../core/native-mobile-sdks";
import { createNativeMobileSdksHandlers } from "./handlers";

const BASE_URL = "http://localhost/api/v2/fmgmake/native-mobile-in-app-sdks-swift-kotlin";

function makePostRequest(body: unknown): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function createManifestPayload(tenantId = "tenant-api-1", surveyId = "survey-1") {
  return {
    action: "register_survey_manifest",
    tenantId,
    surveyId,
    version: 1,
    title: "In-App CSAT",
    platforms: ["ios_swiftui", "android_compose"],
    sheet: {
      presentationStyle: "bottom_sheet",
      targetFrameRateFps: 60,
      supportsReducedMotion: true,
      cornerRadiusDp: 20,
      accentColorHex: "#0B57D0",
      dismissible: true,
      questions: [
        {
          questionId: "q-csat",
          prompt: "How satisfied are you with this feature?",
          kind: "rating",
          required: true,
        },
      ],
    },
    r07Triggers: [
      {
        triggerId: "trig-csat-1",
        eventName: "task_completed",
        delayMs: 500,
        cooldownHours: 24,
        maxImpressions: 3,
      },
    ],
  };
}

describe("native-mobile-in-app-sdks-swift-kotlin route handlers", () => {
  test("registers a manifest and serves an SDK handshake with ETag header", async () => {
    const handlers = createNativeMobileSdksHandlers(new NativeMobileSdksService());

    const regRes = await handlers.POST(makePostRequest(createManifestPayload()));
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as { ok: boolean; data: { etag: string } };
    expect(regJson.ok).toBe(true);
    expect(regJson.data.etag).toMatch(/^W\/"fnv1a-[0-9a-f]{8}"$/);

    const hsRes = await handlers.POST(
      makePostRequest({
        action: "handshake_sdk",
        tenantId: "tenant-api-1",
        platform: "android_compose",
        sdkVersion: "1.2.0",
        osVersion: "14.0",
      })
    );
    expect(hsRes.status).toBe(200);
    const hsJson = (await hsRes.json()) as {
      ok: boolean;
      data: { renderer: string; etag: string; r07TriggerBindings: readonly unknown[] };
    };
    expect(hsJson.ok).toBe(true);
    expect(hsJson.data.renderer).toBe("JetpackCompose");
    expect(hsRes.headers.get("ETag")).toBe(hsJson.data.etag);
    expect(hsJson.data.r07TriggerBindings).toHaveLength(1);
  });

  test("syncs offline queue batches with idempotent duplicate suppression", async () => {
    const handlers = createNativeMobileSdksHandlers(new NativeMobileSdksService());
    await handlers.POST(makePostRequest(createManifestPayload()));

    const syncPayload = {
      action: "sync_offline_queue",
      tenantId: "tenant-api-1",
      deviceId: "pixel-9-pro",
      platform: "android_compose",
      items: [
        {
          clientEventId: "offline-evt-1",
          surveyId: "survey-1",
          submittedAt: "2026-12-18T12:00:00Z",
          answers: { "q-csat": 5 },
        },
      ],
    };

    const firstRes = await handlers.POST(makePostRequest(syncPayload));
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as { data: { acceptedCount: number } };
    expect(firstJson.data.acceptedCount).toBe(1);

    const retryRes = await handlers.POST(makePostRequest(syncPayload));
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as { data: { duplicateCount: number } };
    expect(retryJson.data.duplicateCount).toBe(1);
  });

  test("records crash-free telemetry and returns tenant-scoped health via GET", async () => {
    const handlers = createNativeMobileSdksHandlers(new NativeMobileSdksService());

    const telRes = await handlers.POST(
      makePostRequest({
        action: "record_telemetry",
        tenantId: "tenant-api-1",
        platform: "ios_swiftui",
        osVersion: "18.1",
        sdkVersion: "1.4.0",
        sessions: 25000,
        crashes: 5,
      })
    );
    expect(telRes.status).toBe(200);

    const getRes = await handlers.GET(new Request(`${BASE_URL}?tenantId=tenant-api-1`));
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      data: { totalSessions: number; crashFreeRatePercent: number; meetsSlo: boolean };
    };
    expect(getJson.ok).toBe(true);
    expect(getJson.data.totalSessions).toBe(25000);
    expect(getJson.data.crashFreeRatePercent).toBe(99.98);
    expect(getJson.data.meetsSlo).toBe(true);
  });

  test("returns 400 when GET omits tenantId or supplies an unsupported platform filter", async () => {
    const handlers = createNativeMobileSdksHandlers(new NativeMobileSdksService());

    const missingTenant = await handlers.GET(new Request(BASE_URL));
    expect(missingTenant.status).toBe(400);

    const badPlatform = await handlers.GET(
      new Request(`${BASE_URL}?tenantId=tenant-api-1&platform=flutter_web`)
    );
    expect(badPlatform.status).toBe(400);
  });

  test("returns 400 for unknown POST actions or malformed JSON", async () => {
    const handlers = createNativeMobileSdksHandlers(new NativeMobileSdksService());

    const unknownAction = await handlers.POST(makePostRequest({ action: "unknown_op" }));
    expect(unknownAction.status).toBe(400);

    const invalidJson = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(invalidJson.status).toBe(400);
  });

  test("returns 413 when a registered survey manifest exceeds the 80KB budget", async () => {
    const handlers = createNativeMobileSdksHandlers(new NativeMobileSdksService());
    const base = createManifestPayload();
    const oversized = {
      ...base,
      sheet: {
        ...base.sheet,
        questions: Array.from({ length: 180 }, (_, index) => ({
          questionId: `q-${index}`,
          prompt: `Large payload prompt ${index} ${"z".repeat(520)}`,
          kind: "short_text",
          required: false,
        })),
      },
    };

    const res = await handlers.POST(makePostRequest(oversized));
    expect(res.status).toBe(413);
    const json = (await res.json()) as { ok: boolean; code: string };
    expect(json.ok).toBe(false);
    expect(json.code).toBe("PAYLOAD_BUDGET_EXCEEDED");
  });
});
