export const FEATURE_ID = "R22-F29";
export const OWNERSHIP_ID = "OWN-09";
export const CONTRACT_ID = "contracts.audio.tts.http.v1";
export const ADAPTER_KIND = "THIN-ADAPTER";
export const OWNER_MODULE = "R02";
export const MODULE_DEPENDENCIES: readonly string[] = ["R02", "R10"];
export const DB_TABLE_MODEL = "fmgmake_audio_media_sessions_f29";
export const CLOUD_EVENT_TYPE = "com.meridian.r22.r02_multilingual_tts_r10_voice_command_mode.v1";
export const TTFA_SLA_MS = 220;

export type SupportedLocale =
  | "en-US"
  | "hi-IN"
  | "es-ES"
  | "fr-FR"
  | "de-DE"
  | "ja-JP"
  | "ar-SA"
  | "pt-BR"
  | "zh-CN"
  | "ko-KR";

export type AudioCodec = "pcm_16khz" | "opus_24khz" | "opus_48khz";

export type TtsEngineStatus = "healthy" | "degraded";

export type DeliveryMode = "streaming_audio" | "text_transcript_fallback";

export type SessionStatus = "active" | "completed" | "degraded" | "closed";

export type RebacScope =
  | "audio:tts:synthesize"
  | "audio:voice:command"
  | "audio:vad:classify"
  | "audio:session:read"
  | "audio:session:manage";

export interface RebacContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly scopes: readonly RebacScope[];
}

export type VadFrameLabel = "speech" | "silence" | "endpoint";

export interface VadFrameInput {
  readonly frameIndex: number;
  readonly speechProbability: number;
  readonly rmsDb: number;
  readonly frameDurationMs: number;
  readonly trailingSilenceMs: number;
}

export interface VadClassificationResult {
  readonly sessionId: string;
  readonly frameIndex: number;
  readonly label: VadFrameLabel;
  readonly speechProbability: number;
  readonly threshold: number;
  readonly endpointTriggered: boolean;
  readonly trailingSilenceMs: number;
  readonly classifiedAt: string;
}

export type VoiceCommandIntent =
  | "navigate"
  | "search"
  | "playback_control"
  | "dictate"
  | "translate"
  | "system_action"
  | "unknown";

export interface VoiceCommandRouteInput {
  readonly sessionId: string;
  readonly transcript: string;
  readonly locale: SupportedLocale;
  readonly vadEndpointConfirmed?: boolean;
}

export interface VoiceCommandRouteResult {
  readonly commandId: string;
  readonly sessionId: string;
  readonly tenantId: string;
  readonly locale: SupportedLocale;
  readonly transcript: string;
  readonly intent: VoiceCommandIntent;
  readonly targetRoute: string;
  readonly confidence: number;
  readonly slots: Readonly<Record<string, string>>;
  readonly vadEndpointConfirmed: boolean;
  readonly routedAt: string;
}

export interface AudioStreamChunk {
  readonly sequence: number;
  readonly codec: AudioCodec;
  readonly sampleRateHz: number;
  readonly durationMs: number;
  readonly byteLength: number;
  readonly checksum: string;
  readonly isFinal: boolean;
}

export interface SynthesizeTtsInput {
  readonly sessionId?: string;
  readonly text: string;
  readonly locale: SupportedLocale;
  readonly voiceId?: string;
  readonly codec?: AudioCodec;
  readonly speakingRate?: number;
  readonly simulatedTtfaMs?: number;
}

export interface SynthesizeTtsResult {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly locale: SupportedLocale;
  readonly voiceId: string;
  readonly codec: AudioCodec;
  readonly deliveryMode: DeliveryMode;
  readonly degradedMode: boolean;
  readonly fallbackReason: string | null;
  readonly transcriptText: string;
  readonly chunks: readonly AudioStreamChunk[];
  readonly totalDurationMs: number;
  readonly ttfaMs: number;
  readonly withinSla: boolean;
  readonly slaTargetMs: number;
  readonly cloudEventId: string;
}

export interface AudioMediaSessionRecord {
  readonly tableModel: typeof DB_TABLE_MODEL;
  readonly sessionId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly locale: SupportedLocale;
  readonly codec: AudioCodec;
  readonly voiceId: string;
  readonly status: SessionStatus;
  readonly deliveryMode: DeliveryMode;
  readonly lastTranscript: string;
  readonly chunkCount: number;
  readonly lastTtfaMs: number | null;
  readonly slaBreachCount: number;
  readonly vadEndpointCount: number;
  readonly routedCommandCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SlaMetricsSummary {
  readonly slaTargetMs: number;
  readonly totalSamples: number;
  readonly withinSlaCount: number;
  readonly breachCount: number;
  readonly complianceRate: number;
  readonly p50TtfaMs: number;
  readonly p95TtfaMs: number;
  readonly maxTtfaMs: number;
}

export interface MultimodalCloudEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly ownershipId: typeof OWNERSHIP_ID;
  readonly contractId: typeof CONTRACT_ID;
  readonly tableModel: typeof DB_TABLE_MODEL;
  readonly action:
    | "session.created"
    | "tts.synthesized"
    | "tts.fallback_transcript"
    | "vad.endpoint_detected"
    | "voice_command.routed";
  readonly tenantId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly locale: SupportedLocale;
  readonly deliveryMode?: DeliveryMode;
  readonly ttfaMs?: number;
  readonly withinSla?: boolean;
  readonly intent?: VoiceCommandIntent;
}

export interface MultimodalCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: MultimodalCloudEventData;
}

export type MultimodalErrorCode =
  | "FORBIDDEN_SCOPE"
  | "TENANT_ISOLATION_VIOLATION"
  | "SESSION_NOT_FOUND"
  | "INVALID_INPUT";

export class MultimodalServiceError extends Error {
  readonly code: MultimodalErrorCode;
  readonly statusCode: number;

  constructor(code: MultimodalErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "MultimodalServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface VadThresholds {
  readonly speechProbabilityThreshold: number;
  readonly endpointSilenceMs: number;
}

export interface MultimodalServiceConfig {
  readonly engineStatus?: TtsEngineStatus;
  readonly vadThresholds?: VadThresholds;
  readonly cloudEventSink?: (event: MultimodalCloudEvent) => void;
  readonly now?: () => Date;
}
