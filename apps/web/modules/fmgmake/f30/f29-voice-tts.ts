import { sha256Hex } from "../crypto";
import type { F29AudioMediaSessionRecord, F29AudioMediaSessionRepository } from "./prisma-repositories";
import { BATCH6_CONTRACTS, type CloudEventEnvelope, type F29VoiceTtsInput } from "./schemas";

export interface F29VoiceTtsResult {
  readonly record: F29AudioMediaSessionRecord;
  readonly streamingChunks: readonly { readonly seq: number; readonly bytes: number }[];
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly mode: string;
    readonly languageCode: string;
    readonly commandIntent: string | null;
    readonly status: string;
  }>;
}

function classifyVoiceCommandIntent(transcript: string): string {
  const normalized = transcript.toLowerCase();
  if (normalized.includes("submit") || normalized.includes("send")) {
    return "form.submit";
  }
  if (normalized.includes("next") || normalized.includes("continue")) {
    return "form.next_step";
  }
  if (normalized.includes("back") || normalized.includes("previous")) {
    return "form.previous_step";
  }
  if (normalized.includes("clear") || normalized.includes("reset")) {
    return "form.clear_field";
  }
  return "form.dictate_answer";
}

function buildStreamingChunkPlan(
  textLength: number,
  codec: string
): readonly { readonly seq: number; readonly bytes: number }[] {
  const chunkSize = codec === "opus_24k" ? 320 : 640;
  const count = Math.max(1, Math.min(32, Math.ceil(textLength / 48)));
  const chunks: { readonly seq: number; readonly bytes: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    chunks.push({ seq: i + 1, bytes: chunkSize });
  }
  return chunks;
}

export async function processVoiceTtsSession(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F29VoiceTtsInput;
  readonly repository: F29AudioMediaSessionRepository;
}): Promise<F29VoiceTtsResult> {
  const startedAt = Date.now();
  const degraded = Boolean(params.input.simulateEngineDegraded);
  const effectiveCodec = degraded ? "pcm_16k" : params.input.codec;
  const streamingChunks = buildStreamingChunkPlan(params.input.transcriptOrText.length, effectiveCodec);
  const commandIntent =
    params.input.mode === "voice_command" ? classifyVoiceCommandIntent(params.input.transcriptOrText) : null;

  const streamChecksumHex = await sha256Hex(
    `${params.tenantId}|${params.input.mode}|${params.input.languageCode}|${effectiveCodec}|${params.input.transcriptOrText}`
  );
  const ttfaLatencyMs = Math.max(1, Date.now() - startedAt);
  const status = degraded ? "degraded_cpu_pcm_fallback" : "streaming_ready";
  const cloudEventId = `evt_f29_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    mode: params.input.mode,
    languageCode: params.input.languageCode,
    voiceProfile: params.input.voiceProfile,
    codec: effectiveCodec,
    vadEndpointMs: params.input.vadSilenceThresholdMs,
    ttfaLatencyMs,
    chunkCount: streamingChunks.length,
    commandIntent,
    streamChecksumHex,
    status,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly mode: string;
    readonly languageCode: string;
    readonly commandIntent: string | null;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH6_CONTRACTS.f29.routeSlug}`,
    type: BATCH6_CONTRACTS.f29.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      mode: record.mode,
      languageCode: record.languageCode,
      commandIntent: record.commandIntent,
      status: record.status,
    },
  };

  return { record, streamingChunks, degraded, cloudEvent };
}

export async function getAudioMediaSessionById(
  tenantId: string,
  id: string,
  repository: F29AudioMediaSessionRepository
): Promise<F29AudioMediaSessionRecord | null> {
  if (!tenantId || !id) {
    return null;
  }
  const records = await repository.listByTenant(tenantId, 200);
  return records.find((record) => record.id === id && record.tenantId === tenantId) ?? null;
}
