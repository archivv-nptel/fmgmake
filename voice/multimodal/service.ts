import { type AudioMediaSessionRepository, InMemoryAudioMediaSessionRepository } from "./repository";
import {
  type AudioCodec,
  type AudioMediaSessionRecord,
  type AudioStreamChunk,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  DB_TABLE_MODEL,
  FEATURE_ID,
  type MultimodalCloudEvent,
  type MultimodalCloudEventData,
  type MultimodalServiceConfig,
  MultimodalServiceError,
  OWNERSHIP_ID,
  type RebacContext,
  type RebacScope,
  type SlaMetricsSummary,
  type SupportedLocale,
  type SynthesizeTtsInput,
  type SynthesizeTtsResult,
  TTFA_SLA_MS,
  type TtsEngineStatus,
  type VadClassificationResult,
  type VadFrameInput,
  type VadFrameLabel,
  type VadThresholds,
  type VoiceCommandIntent,
  type VoiceCommandRouteInput,
  type VoiceCommandRouteResult,
} from "./types";

const DEFAULT_VAD_THRESHOLDS: VadThresholds = {
  speechProbabilityThreshold: 0.5,
  endpointSilenceMs: 450,
};

const VOICE_BY_LOCALE: Readonly<Record<SupportedLocale, string>> = {
  "en-US": "meridian-en-aria-v1",
  "hi-IN": "meridian-hi-kavya-v1",
  "es-ES": "meridian-es-elena-v1",
  "fr-FR": "meridian-fr-claire-v1",
  "de-DE": "meridian-de-lukas-v1",
  "ja-JP": "meridian-ja-haruka-v1",
  "ar-SA": "meridian-ar-layla-v1",
  "pt-BR": "meridian-pt-camila-v1",
  "zh-CN": "meridian-zh-mei-v1",
  "ko-KR": "meridian-ko-seojun-v1",
};

const CODEC_SPECS: Readonly<
  Record<AudioCodec, { readonly sampleRateHz: number; readonly bytesPerMs: number }>
> = {
  pcm_16khz: { sampleRateHz: 16000, bytesPerMs: 32 },
  opus_24khz: { sampleRateHz: 24000, bytesPerMs: 6 },
  opus_48khz: { sampleRateHz: 48000, bytesPerMs: 12 },
};

const INTENT_RULES: readonly {
  readonly intent: VoiceCommandIntent;
  readonly targetRoute: string;
  readonly keywords: readonly string[];
  readonly confidence: number;
}[] = [
  {
    intent: "navigate",
    targetRoute: "/r10/voice/navigate",
    keywords: ["open", "go to", "navigate", "show page", "switch to", "खोलो"],
    confidence: 0.94,
  },
  {
    intent: "search",
    targetRoute: "/r10/voice/search",
    keywords: ["search", "find", "look up", "query", "खोजो"],
    confidence: 0.92,
  },
  {
    intent: "playback_control",
    targetRoute: "/r10/voice/playback",
    keywords: ["pause", "resume", "stop", "replay", "mute", "unmute", "रुको"],
    confidence: 0.96,
  },
  {
    intent: "translate",
    targetRoute: "/r10/voice/translate",
    keywords: ["translate", "in hindi", "in spanish", "in french", "अनुवाद"],
    confidence: 0.91,
  },
  {
    intent: "dictate",
    targetRoute: "/r10/voice/dictate",
    keywords: ["dictate", "write", "compose", "note", "लिखो"],
    confidence: 0.89,
  },
  {
    intent: "system_action",
    targetRoute: "/r10/voice/system",
    keywords: ["save", "cancel", "confirm", "help", "settings"],
    confidence: 0.9,
  },
];

export function deterministicDigest(input: string): string {
  let hashA = 0x811c9dc5;
  let hashB = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    hashA = Math.imul(hashA ^ code, 0x01000193) >>> 0;
    hashB = Math.imul(hashB ^ (code + i), 0x85ebca6b) >>> 0;
  }
  const partA = hashA.toString(16).padStart(8, "0");
  const partB = hashB.toString(16).padStart(8, "0");
  return `${partA}${partB}`;
}

function assertRebacScope(ctx: RebacContext, requiredScope: RebacScope): void {
  if (!ctx.tenantId.trim() || !ctx.actorId.trim()) {
    throw new MultimodalServiceError(
      "INVALID_INPUT",
      "ReBAC context requires non-empty tenantId and actorId",
      400
    );
  }
  if (!ctx.scopes.includes(requiredScope)) {
    throw new MultimodalServiceError(
      "FORBIDDEN_SCOPE",
      `[SES-1] Missing required ReBAC scope: ${requiredScope}`,
      403
    );
  }
}

function assertTenantOwnership(session: AudioMediaSessionRecord, tenantId: string): void {
  if (session.tenantId !== tenantId) {
    throw new MultimodalServiceError(
      "TENANT_ISOLATION_VIOLATION",
      `[SES-1] Session ${session.sessionId} does not belong to tenant ${tenantId}`,
      403
    );
  }
}

function frameAudioChunks(
  sessionId: string,
  text: string,
  codec: AudioCodec,
  speakingRate: number
): { readonly chunks: readonly AudioStreamChunk[]; readonly totalDurationMs: number } {
  const spec = CODEC_SPECS[codec];
  const normalizedWords = text.trim().split(/\s+/).filter(Boolean);
  const clampedRate = Math.max(0.5, Math.min(2.0, speakingRate));
  const rawDurationMs = Math.max(120, Math.round((normalizedWords.length * 320) / clampedRate));
  const chunkDurationMs = 120;
  const chunkCount = Math.max(1, Math.ceil(rawDurationMs / chunkDurationMs));
  const chunks: AudioStreamChunk[] = [];

  for (let i = 0; i < chunkCount; i += 1) {
    const remaining = rawDurationMs - i * chunkDurationMs;
    const durationMs = Math.min(chunkDurationMs, Math.max(20, remaining));
    const byteLength = durationMs * spec.bytesPerMs;
    const checksum = deterministicDigest(`${sessionId}:${codec}:${i}:${durationMs}:${text}`);
    chunks.push({
      sequence: i,
      codec,
      sampleRateHz: spec.sampleRateHz,
      durationMs,
      byteLength,
      checksum,
      isFinal: i === chunkCount - 1,
    });
  }

  return { chunks, totalDurationMs: rawDurationMs };
}

function estimateTtfaMs(codec: AudioCodec, textLength: number): number {
  const baseMs = codec === "pcm_16khz" ? 68 : codec === "opus_24khz" ? 84 : 96;
  const textPenalty = Math.min(80, Math.floor(textLength / 25) * 6);
  return baseMs + textPenalty;
}

function matchVoiceCommandIntent(transcript: string): {
  readonly intent: VoiceCommandIntent;
  readonly targetRoute: string;
  readonly confidence: number;
  readonly slots: Readonly<Record<string, string>>;
} {
  const lower = transcript.trim().toLowerCase();
  for (const rule of INTENT_RULES) {
    const matchedKeyword = rule.keywords.find((kw) => lower.includes(kw));
    if (matchedKeyword) {
      const target = lower.replace(matchedKeyword, "").trim();
      const slots: Record<string, string> = { keyword: matchedKeyword };
      if (target.length > 0) {
        slots["target"] = target;
      }
      return {
        intent: rule.intent,
        targetRoute: rule.targetRoute,
        confidence: rule.confidence,
        slots,
      };
    }
  }
  return {
    intent: "unknown",
    targetRoute: "/r10/voice/fallback",
    confidence: 0.35,
    slots: { raw: transcript.trim() },
  };
}

export class MultimodalVoiceService {
  private readonly repository: AudioMediaSessionRepository;
  private readonly vadThresholds: VadThresholds;
  private readonly cloudEventSink?: (event: MultimodalCloudEvent) => void;
  private readonly now: () => Date;
  private engineStatus: TtsEngineStatus;
  private sequenceCounter = 0;

  constructor(repository?: AudioMediaSessionRepository, config?: MultimodalServiceConfig) {
    this.repository = repository ?? new InMemoryAudioMediaSessionRepository();
    this.engineStatus = config?.engineStatus ?? "healthy";
    this.vadThresholds = config?.vadThresholds ?? DEFAULT_VAD_THRESHOLDS;
    this.cloudEventSink = config?.cloudEventSink;
    this.now = config?.now ?? (() => new Date());
  }

  setEngineStatus(status: TtsEngineStatus): void {
    this.engineStatus = status;
  }

  getEngineStatus(): TtsEngineStatus {
    return this.engineStatus;
  }

  createSession(
    ctx: RebacContext,
    locale: SupportedLocale,
    codec: AudioCodec = "opus_24khz",
    voiceId?: string
  ): AudioMediaSessionRecord {
    assertRebacScope(ctx, "audio:session:manage");
    const timestamp = this.now().toISOString();
    const sessionId = this.nextId("ses", `${ctx.tenantId}:${ctx.actorId}`);
    const resolvedVoice = voiceId ?? VOICE_BY_LOCALE[locale];

    const record: AudioMediaSessionRecord = {
      tableModel: DB_TABLE_MODEL,
      sessionId,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      locale,
      codec,
      voiceId: resolvedVoice,
      status: this.engineStatus === "degraded" ? "degraded" : "active",
      deliveryMode: this.engineStatus === "degraded" ? "text_transcript_fallback" : "streaming_audio",
      lastTranscript: "",
      chunkCount: 0,
      lastTtfaMs: null,
      slaBreachCount: 0,
      vadEndpointCount: 0,
      routedCommandCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.repository.saveSession(record);
    this.emitCloudEvent({
      featureId: FEATURE_ID,
      ownershipId: OWNERSHIP_ID,
      contractId: CONTRACT_ID,
      tableModel: DB_TABLE_MODEL,
      action: "session.created",
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      sessionId,
      locale,
      deliveryMode: record.deliveryMode,
    });

    return record;
  }

  synthesize(ctx: RebacContext, input: SynthesizeTtsInput): SynthesizeTtsResult {
    assertRebacScope(ctx, "audio:tts:synthesize");
    const text = input.text.trim();
    if (!text) {
      throw new MultimodalServiceError("INVALID_INPUT", "TTS synthesis text must be non-empty", 400);
    }

    const codec = input.codec ?? "opus_24khz";
    const voiceId = input.voiceId ?? VOICE_BY_LOCALE[input.locale];
    const session = this.resolveOrCreateSession(ctx, input.sessionId, input.locale, codec, voiceId);

    if (this.engineStatus === "degraded") {
      return this.buildDegradedFallbackResult(ctx, session, text, codec, voiceId);
    }

    const speakingRate = input.speakingRate ?? 1.0;
    const { chunks, totalDurationMs } = frameAudioChunks(session.sessionId, text, codec, speakingRate);
    const ttfaMs = input.simulatedTtfaMs ?? estimateTtfaMs(codec, text.length);
    const withinSla = ttfaMs < TTFA_SLA_MS;

    this.repository.recordTtfaSample(ctx.tenantId, ttfaMs);
    this.repository.updateSession(session.sessionId, {
      status: "active",
      deliveryMode: "streaming_audio",
      lastTranscript: text,
      chunkCount: session.chunkCount + chunks.length,
      lastTtfaMs: ttfaMs,
      slaBreachCount: session.slaBreachCount + (withinSla ? 0 : 1),
      updatedAt: this.now().toISOString(),
    });

    const event = this.emitCloudEvent({
      featureId: FEATURE_ID,
      ownershipId: OWNERSHIP_ID,
      contractId: CONTRACT_ID,
      tableModel: DB_TABLE_MODEL,
      action: "tts.synthesized",
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      sessionId: session.sessionId,
      locale: input.locale,
      deliveryMode: "streaming_audio",
      ttfaMs,
      withinSla,
    });

    return {
      sessionId: session.sessionId,
      tenantId: ctx.tenantId,
      locale: input.locale,
      voiceId,
      codec,
      deliveryMode: "streaming_audio",
      degradedMode: false,
      fallbackReason: null,
      transcriptText: text,
      chunks,
      totalDurationMs,
      ttfaMs,
      withinSla,
      slaTargetMs: TTFA_SLA_MS,
      cloudEventId: event.id,
    };
  }

  classifyVadFrame(ctx: RebacContext, sessionId: string, frame: VadFrameInput): VadClassificationResult {
    assertRebacScope(ctx, "audio:vad:classify");
    const session = this.getAuthorizedSession(ctx, sessionId);
    const threshold = this.vadThresholds.speechProbabilityThreshold;

    let label: VadFrameLabel = "silence";
    let endpointTriggered = false;
    if (frame.speechProbability >= threshold) {
      label = "speech";
    } else if (frame.trailingSilenceMs >= this.vadThresholds.endpointSilenceMs) {
      label = "endpoint";
      endpointTriggered = true;
    }

    const classifiedAt = this.now().toISOString();
    if (endpointTriggered) {
      this.repository.updateSession(session.sessionId, {
        vadEndpointCount: session.vadEndpointCount + 1,
        updatedAt: classifiedAt,
      });
      this.emitCloudEvent({
        featureId: FEATURE_ID,
        ownershipId: OWNERSHIP_ID,
        contractId: CONTRACT_ID,
        tableModel: DB_TABLE_MODEL,
        action: "vad.endpoint_detected",
        tenantId: ctx.tenantId,
        actorId: ctx.actorId,
        sessionId: session.sessionId,
        locale: session.locale,
      });
    }

    return {
      sessionId: session.sessionId,
      frameIndex: frame.frameIndex,
      label,
      speechProbability: frame.speechProbability,
      threshold,
      endpointTriggered,
      trailingSilenceMs: frame.trailingSilenceMs,
      classifiedAt,
    };
  }

  routeVoiceCommand(ctx: RebacContext, input: VoiceCommandRouteInput): VoiceCommandRouteResult {
    assertRebacScope(ctx, "audio:voice:command");
    const transcript = input.transcript.trim();
    if (!transcript) {
      throw new MultimodalServiceError("INVALID_INPUT", "Voice command transcript must be non-empty", 400);
    }

    const session = this.getAuthorizedSession(ctx, input.sessionId);
    const matched = matchVoiceCommandIntent(transcript);
    const routedAt = this.now().toISOString();
    const commandId = this.nextId("cmd", `${session.sessionId}:${transcript}`);

    this.repository.updateSession(session.sessionId, {
      lastTranscript: transcript,
      routedCommandCount: session.routedCommandCount + 1,
      updatedAt: routedAt,
    });

    this.emitCloudEvent({
      featureId: FEATURE_ID,
      ownershipId: OWNERSHIP_ID,
      contractId: CONTRACT_ID,
      tableModel: DB_TABLE_MODEL,
      action: "voice_command.routed",
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      sessionId: session.sessionId,
      locale: input.locale,
      intent: matched.intent,
    });

    return {
      commandId,
      sessionId: session.sessionId,
      tenantId: ctx.tenantId,
      locale: input.locale,
      transcript,
      intent: matched.intent,
      targetRoute: matched.targetRoute,
      confidence: matched.confidence,
      slots: matched.slots,
      vadEndpointConfirmed: input.vadEndpointConfirmed ?? false,
      routedAt,
    };
  }

  getSession(ctx: RebacContext, sessionId: string): AudioMediaSessionRecord {
    assertRebacScope(ctx, "audio:session:read");
    return this.getAuthorizedSession(ctx, sessionId);
  }

  listSessions(ctx: RebacContext): readonly AudioMediaSessionRecord[] {
    assertRebacScope(ctx, "audio:session:read");
    return this.repository.listByTenant(ctx.tenantId);
  }

  getSlaSummary(ctx: RebacContext): SlaMetricsSummary {
    assertRebacScope(ctx, "audio:session:read");
    return this.repository.getSlaSummary(ctx.tenantId);
  }

  listCloudEvents(ctx: RebacContext): readonly MultimodalCloudEvent[] {
    assertRebacScope(ctx, "audio:session:read");
    return this.repository.listCloudEvents(ctx.tenantId);
  }

  private resolveOrCreateSession(
    ctx: RebacContext,
    sessionId: string | undefined,
    locale: SupportedLocale,
    codec: AudioCodec,
    voiceId: string
  ): AudioMediaSessionRecord {
    if (sessionId) {
      return this.getAuthorizedSession(ctx, sessionId);
    }
    const timestamp = this.now().toISOString();
    const createdId = this.nextId("ses", `${ctx.tenantId}:${ctx.actorId}`);
    const record: AudioMediaSessionRecord = {
      tableModel: DB_TABLE_MODEL,
      sessionId: createdId,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      locale,
      codec,
      voiceId,
      status: this.engineStatus === "degraded" ? "degraded" : "active",
      deliveryMode: this.engineStatus === "degraded" ? "text_transcript_fallback" : "streaming_audio",
      lastTranscript: "",
      chunkCount: 0,
      lastTtfaMs: null,
      slaBreachCount: 0,
      vadEndpointCount: 0,
      routedCommandCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return this.repository.saveSession(record);
  }

  private buildDegradedFallbackResult(
    ctx: RebacContext,
    session: AudioMediaSessionRecord,
    text: string,
    codec: AudioCodec,
    voiceId: string
  ): SynthesizeTtsResult {
    const fallbackReason = "[SES-2] Audio TTS engine degraded; returning text transcript fallback";
    this.repository.updateSession(session.sessionId, {
      status: "degraded",
      deliveryMode: "text_transcript_fallback",
      lastTranscript: text,
      updatedAt: this.now().toISOString(),
    });

    const event = this.emitCloudEvent({
      featureId: FEATURE_ID,
      ownershipId: OWNERSHIP_ID,
      contractId: CONTRACT_ID,
      tableModel: DB_TABLE_MODEL,
      action: "tts.fallback_transcript",
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      sessionId: session.sessionId,
      locale: session.locale,
      deliveryMode: "text_transcript_fallback",
      ttfaMs: 0,
      withinSla: true,
    });

    return {
      sessionId: session.sessionId,
      tenantId: ctx.tenantId,
      locale: session.locale,
      voiceId,
      codec,
      deliveryMode: "text_transcript_fallback",
      degradedMode: true,
      fallbackReason,
      transcriptText: text,
      chunks: [],
      totalDurationMs: 0,
      ttfaMs: 0,
      withinSla: true,
      slaTargetMs: TTFA_SLA_MS,
      cloudEventId: event.id,
    };
  }

  private getAuthorizedSession(ctx: RebacContext, sessionId: string): AudioMediaSessionRecord {
    const record = this.repository.findById(sessionId);
    if (!record) {
      throw new MultimodalServiceError(
        "SESSION_NOT_FOUND",
        `Audio media session not found: ${sessionId}`,
        404
      );
    }
    assertTenantOwnership(record, ctx.tenantId);
    return record;
  }

  private emitCloudEvent(data: MultimodalCloudEventData): MultimodalCloudEvent {
    const time = this.now().toISOString();
    const id = this.nextId("ce", `${data.tenantId}:${data.action}:${time}`);
    const event: MultimodalCloudEvent = {
      specversion: "1.0",
      id,
      source: `/meridian/${OWNERSHIP_ID.toLowerCase()}/${FEATURE_ID.toLowerCase()}`,
      type: CLOUD_EVENT_TYPE,
      subject: `session/${data.sessionId}`,
      time,
      datacontenttype: "application/json",
      data,
    };
    this.repository.appendCloudEvent(event);
    if (this.cloudEventSink) {
      this.cloudEventSink(event);
    }
    return event;
  }

  private nextId(prefix: string, seed: string): string {
    this.sequenceCounter += 1;
    const digest = deterministicDigest(`${prefix}:${seed}:${this.sequenceCounter}`);
    return `${prefix}_${digest}`;
  }
}
