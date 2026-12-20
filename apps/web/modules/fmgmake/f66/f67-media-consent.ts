import { decryptAes256Gcm, derivePurposeKeyHex, encryptAes256Gcm, sha256Hex } from "../crypto";
import type { MediaConsentCreateInput } from "./schemas";

export const VIDEO_COMPRESS_THRESHOLD_BYTES = 25 * 1024 * 1024;
export const VIDEO_MAX_UNCOMPRESSED_HEIGHT = 720;

export class MediaConsentRequiredError extends Error {
  public readonly statusCode: number;

  constructor(message: string) {
    super(message);
    this.name = "MediaConsentRequiredError";
    this.statusCode = 403;
  }
}

export interface MediaConsentEvaluation {
  readonly compressionProfile: "client_720p_h264" | "passthrough_original";
  readonly compressedApplied: boolean;
  readonly encryptedConsentCipher: string;
  readonly encryptedConsentIv: string;
  readonly transcriptStatus: "r10_whisper_queued_r24_indexed";
  readonly r24SearchableDigest: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.media.consent_clip.indexed.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly clipKey: string;
      readonly mediaType: string;
      readonly compressionProfile: string;
      readonly compressedApplied: boolean;
    };
  };
}

export async function decryptConsentRecord(
  encryptionSecret: string,
  cipherHex: string,
  ivHex: string
): Promise<string> {
  const derivedKey = await derivePurposeKeyHex(encryptionSecret, "aes-encryption");
  return decryptAes256Gcm(derivedKey, cipherHex, ivHex);
}

export async function evaluateMediaConsentClip(
  tenantId: string,
  input: MediaConsentCreateInput,
  encryptionSecret: string
): Promise<MediaConsentEvaluation> {
  if (!input.consentGranted) {
    throw new MediaConsentRequiredError(
      "Explicit audio/video recording consent checkbox must be granted before ingest or Whisper transcription"
    );
  }

  const needs720pCompress =
    input.mediaType === "video" &&
    (input.fileSizeBytes > VIDEO_COMPRESS_THRESHOLD_BYTES ||
      (typeof input.resolutionHeight === "number" && input.resolutionHeight > VIDEO_MAX_UNCOMPRESSED_HEIGHT));

  const compressionProfile: MediaConsentEvaluation["compressionProfile"] = needs720pCompress
    ? "client_720p_h264"
    : "passthrough_original";

  const derivedKey = await derivePurposeKeyHex(encryptionSecret, "aes-encryption");
  const encrypted = await encryptAes256Gcm(
    derivedKey,
    JSON.stringify({
      clipKey: input.clipKey,
      consentGranted: true,
      consentText: input.consentText,
      recordedAt: new Date().toISOString(),
    })
  );

  const r24SearchableDigest = await sha256Hex(
    JSON.stringify({
      tenantId,
      clipKey: input.clipKey,
      mediaType: input.mediaType,
      compressionProfile,
      transcriptPreview: input.transcriptPreview,
    })
  );

  return {
    compressionProfile,
    compressedApplied: needs720pCompress,
    encryptedConsentCipher: encrypted.cipherHex,
    encryptedConsentIv: encrypted.ivHex,
    transcriptStatus: "r10_whisper_queued_r24_indexed",
    r24SearchableDigest,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.media.consent_clip.indexed.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f67`,
      id: `clip-${r24SearchableDigest.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        clipKey: input.clipKey,
        mediaType: input.mediaType,
        compressionProfile,
        compressedApplied: needs720pCompress,
      },
    },
  };
}
