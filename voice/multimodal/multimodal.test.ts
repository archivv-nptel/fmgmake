import { describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  DB_TABLE_MODEL,
  FEATURE_ID,
  InMemoryAudioMediaSessionRepository,
  type MultimodalCloudEvent,
  MultimodalServiceError,
  MultimodalVoiceService,
  type RebacContext,
  TTFA_SLA_MS,
  deterministicDigest,
} from "./index";

const FULL_SCOPES = [
  "audio:tts:synthesize",
  "audio:voice:command",
  "audio:vad:classify",
  "audio:session:read",
  "audio:session:manage",
] as const;

function makeContext(
  tenantId: string,
  actorId = "user-1",
  scopes: RebacContext["scopes"] = FULL_SCOPES
): RebacContext {
  return { tenantId, actorId, scopes };
}

describe("voice/multimodal (R22-F29)", () => {
  test("creates a session stored under fmgmake_audio_media_sessions_f29 and emits CloudEvent", () => {
    const emitted: MultimodalCloudEvent[] = [];
    const service = new MultimodalVoiceService(new InMemoryAudioMediaSessionRepository(), {
      cloudEventSink: (event) => emitted.push(event),
    });

    const session = service.createSession(makeContext("tenant-a"), "hi-IN", "opus_24khz");

    expect(session.tableModel).toBe(DB_TABLE_MODEL);
    expect(session.tenantId).toBe("tenant-a");
    expect(session.locale).toBe("hi-IN");
    expect(session.voiceId).toBe("meridian-hi-kavya-v1");
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe(CLOUD_EVENT_TYPE);
    expect(emitted[0]?.data.action).toBe("session.created");
  });

  test("synthesizes multilingual TTS into sequenced PCM/Opus chunks within <220ms TTFA SLA", () => {
    const service = new MultimodalVoiceService();
    const result = service.synthesize(makeContext("tenant-a"), {
      text: "Namaste, aapki voice command ready hai.",
      locale: "hi-IN",
      codec: "pcm_16khz",
      speakingRate: 1.1,
    });

    expect(result.deliveryMode).toBe("streaming_audio");
    expect(result.degradedMode).toBe(false);
    expect(result.ttfaMs).toBeLessThan(TTFA_SLA_MS);
    expect(result.withinSla).toBe(true);
    expect(result.chunks.length).toBeGreaterThan(0);
    expect(result.chunks[0]?.sampleRateHz).toBe(16000);
    expect(result.chunks[result.chunks.length - 1]?.isFinal).toBe(true);
  });

  test("falls back to text transcript when TTS engine is degraded [SES-2]", () => {
    const service = new MultimodalVoiceService(undefined, {
      engineStatus: "degraded",
    });

    const result = service.synthesize(makeContext("tenant-a"), {
      text: "Engine degraded fallback check.",
      locale: "en-US",
    });

    expect(result.deliveryMode).toBe("text_transcript_fallback");
    expect(result.degradedMode).toBe(true);
    expect(result.fallbackReason).toContain("[SES-2]");
    expect(result.transcriptText).toBe("Engine degraded fallback check.");
    expect(result.chunks).toHaveLength(0);
  });

  test("switches dynamically between healthy and degraded TTS engine modes", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-a");

    const healthy = service.synthesize(ctx, {
      text: "First streaming utterance",
      locale: "es-ES",
    });
    expect(healthy.deliveryMode).toBe("streaming_audio");

    service.setEngineStatus("degraded");
    expect(service.getEngineStatus()).toBe("degraded");

    const degraded = service.synthesize(ctx, {
      sessionId: healthy.sessionId,
      text: "Second fallback utterance",
      locale: "es-ES",
    });
    expect(degraded.deliveryMode).toBe("text_transcript_fallback");
    expect(degraded.chunks).toHaveLength(0);
  });

  test("classifies Silero VAD frames as speech, silence, and endpoint", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-a");
    const session = service.createSession(ctx, "en-US");

    const speech = service.classifyVadFrame(ctx, session.sessionId, {
      frameIndex: 1,
      speechProbability: 0.88,
      rmsDb: -18,
      frameDurationMs: 30,
      trailingSilenceMs: 0,
    });
    const silence = service.classifyVadFrame(ctx, session.sessionId, {
      frameIndex: 2,
      speechProbability: 0.12,
      rmsDb: -54,
      frameDurationMs: 30,
      trailingSilenceMs: 210,
    });
    const endpoint = service.classifyVadFrame(ctx, session.sessionId, {
      frameIndex: 3,
      speechProbability: 0.08,
      rmsDb: -58,
      frameDurationMs: 30,
      trailingSilenceMs: 480,
    });

    expect(speech.label).toBe("speech");
    expect(speech.endpointTriggered).toBe(false);
    expect(silence.label).toBe("silence");
    expect(silence.endpointTriggered).toBe(false);
    expect(endpoint.label).toBe("endpoint");
    expect(endpoint.endpointTriggered).toBe(true);

    const updated = service.getSession(ctx, session.sessionId);
    expect(updated.vadEndpointCount).toBe(1);
  });

  test("routes R10 voice commands for navigate, search, and playback_control intents", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-a");
    const session = service.createSession(ctx, "en-US");

    const nav = service.routeVoiceCommand(ctx, {
      sessionId: session.sessionId,
      transcript: "Open analytics dashboard",
      locale: "en-US",
      vadEndpointConfirmed: true,
    });
    const search = service.routeVoiceCommand(ctx, {
      sessionId: session.sessionId,
      transcript: "Search quarterly revenue report",
      locale: "en-US",
    });
    const playback = service.routeVoiceCommand(ctx, {
      sessionId: session.sessionId,
      transcript: "Pause audio playback",
      locale: "en-US",
    });

    expect(nav.intent).toBe("navigate");
    expect(nav.targetRoute).toBe("/r10/voice/navigate");
    expect(nav.slots["target"]).toBe("analytics dashboard");
    expect(search.intent).toBe("search");
    expect(playback.intent).toBe("playback_control");
  });

  test("routes unrecognized voice commands to fallback unknown intent", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-a");
    const session = service.createSession(ctx, "ja-JP");

    const routed = service.routeVoiceCommand(ctx, {
      sessionId: session.sessionId,
      transcript: "miscellaneous unrecognized phrase",
      locale: "ja-JP",
    });

    expect(routed.intent).toBe("unknown");
    expect(routed.targetRoute).toBe("/r10/voice/fallback");
    expect(routed.confidence).toBeLessThan(0.5);
  });

  test("enforces [SES-1] ReBAC tenant isolation across tenants", () => {
    const service = new MultimodalVoiceService();
    const tenantA = makeContext("tenant-a", "alice");
    const tenantB = makeContext("tenant-b", "bob");

    const sessionA = service.createSession(tenantA, "en-US");

    expect(() => service.getSession(tenantB, sessionA.sessionId)).toThrowError(MultimodalServiceError);
    expect(service.listSessions(tenantB)).toHaveLength(0);
    expect(service.listSessions(tenantA)).toHaveLength(1);
  });

  test("enforces [SES-1] ReBAC scope checks for unauthorized actors", () => {
    const service = new MultimodalVoiceService();
    const readOnlyCtx = makeContext("tenant-a", "viewer", ["audio:session:read"]);

    expect(() =>
      service.synthesize(readOnlyCtx, {
        text: "Should be blocked",
        locale: "en-US",
      })
    ).toThrowError(/Missing required ReBAC scope/);
  });

  test("tracks TTFA SLA metrics including breaches >= 220ms", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-a");

    service.synthesize(ctx, {
      text: "Fast sample one",
      locale: "en-US",
      simulatedTtfaMs: 110,
    });
    service.synthesize(ctx, {
      text: "Fast sample two",
      locale: "en-US",
      simulatedTtfaMs: 150,
    });
    const slow = service.synthesize(ctx, {
      text: "Slow sample three",
      locale: "en-US",
      simulatedTtfaMs: 265,
    });

    expect(slow.withinSla).toBe(false);

    const summary = service.getSlaSummary(ctx);
    expect(summary.slaTargetMs).toBe(220);
    expect(summary.totalSamples).toBe(3);
    expect(summary.withinSlaCount).toBe(2);
    expect(summary.breachCount).toBe(1);
    expect(summary.p50TtfaMs).toBe(150);
    expect(summary.maxTtfaMs).toBe(265);
  });

  test("emits tenant-scoped CloudEvents [SES-3] for all lifecycle actions", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-events");
    const session = service.createSession(ctx, "fr-FR");

    service.synthesize(ctx, {
      sessionId: session.sessionId,
      text: "Bonjour tout le monde",
      locale: "fr-FR",
    });
    service.classifyVadFrame(ctx, session.sessionId, {
      frameIndex: 10,
      speechProbability: 0.05,
      rmsDb: -60,
      frameDurationMs: 30,
      trailingSilenceMs: 500,
    });
    service.routeVoiceCommand(ctx, {
      sessionId: session.sessionId,
      transcript: "Translate this note",
      locale: "fr-FR",
    });

    const events = service.listCloudEvents(ctx);
    expect(events).toHaveLength(4);
    expect(events[0]?.data.featureId).toBe(FEATURE_ID);
    expect(events.map((e) => e.data.action)).toEqual([
      "session.created",
      "tts.synthesized",
      "vad.endpoint_detected",
      "voice_command.routed",
    ]);
  });

  test("produces deterministic unique digests without crypto.createHash", () => {
    const digestA = deterministicDigest("frame:1:hello");
    const digestB = deterministicDigest("frame:1:hello");
    const digestC = deterministicDigest("frame:2:hello");

    expect(digestA).toBe(digestB);
    expect(digestA).not.toBe(digestC);
    expect(digestA).toHaveLength(16);
  });

  test("rejects empty TTS text and missing sessions with typed MultimodalServiceError", () => {
    const service = new MultimodalVoiceService();
    const ctx = makeContext("tenant-a");

    expect(() => service.synthesize(ctx, { text: "   ", locale: "en-US" })).toThrowError(
      MultimodalServiceError
    );

    expect(() => service.getSession(ctx, "ses_nonexistent")).toThrowError(MultimodalServiceError);
  });
});
