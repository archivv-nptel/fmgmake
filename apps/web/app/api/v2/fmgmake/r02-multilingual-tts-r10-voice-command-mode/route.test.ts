import { beforeEach, describe, expect, test } from "vitest";
import { resetMultimodalService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/r02-multilingual-tts-r10-voice-command-mode";

function makeHeaders(tenantId: string, scopes?: string, actorId = "actor-1"): HeadersInit {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
  };
  if (scopes !== undefined) {
    headers["x-rebac-scopes"] = scopes;
  }
  return headers;
}

describe("API /api/v2/fmgmake/r02-multilingual-tts-r10-voice-command-mode", () => {
  beforeEach(() => {
    resetMultimodalService();
  });

  test("GET returns contract metadata, SLA summary, and tenant sessions", async () => {
    const response = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: makeHeaders("tenant-alpha"),
      })
    );

    expect(response.status).toBe(200);
    const data: Record<string, unknown> = await response.json();
    expect(data["featureId"]).toBe("R22-F29");
    expect(data["contractId"]).toBe("contracts.audio.tts.http.v1");
    expect(data["tableModel"]).toBe("fmgmake_audio_media_sessions_f29");
    expect(data["slaTargetMs"]).toBe(220);
  });

  test("POST synthesize creates streaming audio chunks within TTFA SLA", async () => {
    const response = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "synthesize",
          text: "Welcome to multilingual voice command mode.",
          locale: "en-US",
          codec: "opus_24khz",
        }),
      })
    );

    expect(response.status).toBe(200);
    const data: {
      synthesis: {
        deliveryMode: string;
        withinSla: boolean;
        chunks: readonly unknown[];
      };
    } = await response.json();
    expect(data.synthesis.deliveryMode).toBe("streaming_audio");
    expect(data.synthesis.withinSla).toBe(true);
    expect(data.synthesis.chunks.length).toBeGreaterThan(0);
  });

  test("POST set_engine_status degraded triggers [SES-2] text transcript fallback", async () => {
    const degradeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "set_engine_status",
          engineStatus: "degraded",
        }),
      })
    );
    expect(degradeRes.status).toBe(200);

    const synthRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "synthesize",
          text: "Fallback transcript message",
          locale: "hi-IN",
        }),
      })
    );
    expect(synthRes.status).toBe(200);
    const data: {
      synthesis: {
        deliveryMode: string;
        degradedMode: boolean;
        chunks: readonly unknown[];
      };
    } = await synthRes.json();
    expect(data.synthesis.deliveryMode).toBe("text_transcript_fallback");
    expect(data.synthesis.degradedMode).toBe(true);
    expect(data.synthesis.chunks).toHaveLength(0);
  });

  test("POST classify_vad and route_command execute end-to-end on a created session", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "create_session",
          locale: "en-US",
          codec: "pcm_16khz",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created: { session: { sessionId: string } } = await createRes.json();
    const sessionId = created.session.sessionId;

    const vadRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "classify_vad",
          sessionId,
          frameIndex: 4,
          speechProbability: 0.04,
          rmsDb: -62,
          frameDurationMs: 30,
          trailingSilenceMs: 500,
        }),
      })
    );
    expect(vadRes.status).toBe(200);
    const vadData: { vad: { label: string; endpointTriggered: boolean } } = await vadRes.json();
    expect(vadData.vad.label).toBe("endpoint");
    expect(vadData.vad.endpointTriggered).toBe(true);

    const routeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "route_command",
          sessionId,
          transcript: "Search invoice records",
          locale: "en-US",
          vadEndpointConfirmed: true,
        }),
      })
    );
    expect(routeRes.status).toBe(200);
    const routeData: { command: { intent: string; targetRoute: string } } = await routeRes.json();
    expect(routeData.command.intent).toBe("search");
    expect(routeData.command.targetRoute).toBe("/r10/voice/search");
  });

  test("enforces [SES-1] tenant isolation and missing tenant header validation", async () => {
    const missingHeaderRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(missingHeaderRes.status).toBe(400);

    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-owner"),
        body: JSON.stringify({ action: "create_session", locale: "en-US" }),
      })
    );
    const created: { session: { sessionId: string } } = await createRes.json();

    const crossTenantRes = GET(
      new Request(`${BASE_URL}?sessionId=${created.session.sessionId}`, {
        method: "GET",
        headers: makeHeaders("tenant-other"),
      })
    );
    expect(crossTenantRes.status).toBe(403);
  });

  test("rejects unauthorized ReBAC scope and invalid action", async () => {
    const forbiddenRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha", "audio:session:read"),
        body: JSON.stringify({
          action: "synthesize",
          text: "Blocked by ReBAC",
          locale: "en-US",
        }),
      })
    );
    expect(forbiddenRes.status).toBe(403);

    const invalidActionRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha"),
        body: JSON.stringify({ action: "unknown_action" }),
      })
    );
    expect(invalidActionRes.status).toBe(400);
  });
});
