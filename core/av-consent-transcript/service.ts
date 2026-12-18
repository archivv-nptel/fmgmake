import type {
  AvClipRecord,
  AvConsentErrorCode,
  ConsentRecord,
  IngestClipInput,
  IngestTranscriptInput,
  R08StorageReference,
  TranscodePolicyInput,
  TranscodeReason,
  TranscodeRecommendation,
  TranscriptRecord,
  TranscriptSearchHit,
  TranscriptSearchQuery,
  TranscriptSearchResponse,
  TranscriptSegment,
  TranscriptSegmentInput,
} from "./types";

export const MAX_DIRECT_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_DIRECT_VIDEO_HEIGHT_PX = 720;
const DEFAULT_R08_BUCKET = "fmgmake-r08-research-media";
const DEFAULT_WHISPER_MODEL = "whisper-large-v3";
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;

export class AvConsentError extends Error {
  readonly code: AvConsentErrorCode;
  readonly statusCode: number;

  constructor(code: AvConsentErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "AvConsentError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function fnv1aHex(input: string): string {
  let hashA = 0x811c9dc5;
  let hashB = 0x01000193;

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    hashA ^= code;
    hashA = Math.imul(hashA, 0x01000193);
    hashB ^= code + (i & 0xff);
    hashB = Math.imul(hashB, 0x85ebca6b);
  }

  const partA = (hashA >>> 0).toString(16).padStart(8, "0");
  const partB = (hashB >>> 0).toString(16).padStart(8, "0");
  return `${partA}${partB}`;
}

function sanitizeFileName(fileName: string): string {
  const cleaned = fileName
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, "-")
    .replaceAll(/-+/g, "-");
  return cleaned.length > 0 ? cleaned : "clip.bin";
}

function tokenizeText(text: string): string[] {
  const rawTokens = text.toLowerCase().split(/[^a-z0-9]+/u);
  const tokens: string[] = [];
  for (const token of rawTokens) {
    if (token.length > 0) {
      tokens.push(token);
    }
  }
  return tokens;
}

function uniqueTokens(tokens: string[]): string[] {
  return [...new Set(tokens)];
}

export function evaluateTranscodePolicy(input: TranscodePolicyInput): TranscodeRecommendation {
  if (input.mediaKind === "audio") {
    return {
      recommended: false,
      reasons: [],
      targetMaxHeightPx: MAX_DIRECT_VIDEO_HEIGHT_PX,
      targetVideoCodec: "none",
      targetAudioCodec: "aac",
      targetBitrateKbps: 128,
      estimatedCompressedBytes: input.fileSizeBytes,
      policyNote: "Audio clip eligible for direct R08 upload without video transcoding.",
    };
  }

  const reasons: TranscodeReason[] = [];
  if (input.fileSizeBytes > MAX_DIRECT_UPLOAD_BYTES) {
    reasons.push("EXCEEDS_50MB_LIMIT");
  }
  if (typeof input.videoHeightPx === "number" && input.videoHeightPx > MAX_DIRECT_VIDEO_HEIGHT_PX) {
    reasons.push("EXCEEDS_720P_HEIGHT");
  }

  const recommended = reasons.length > 0;
  const estimatedCompressedBytes = recommended
    ? Math.max(1, Math.min(Math.round(input.fileSizeBytes * 0.45), MAX_DIRECT_UPLOAD_BYTES))
    : input.fileSizeBytes;
  const policyNote = recommended
    ? "Recommend client-side 720p H.264/AAC compression before R08 upload."
    : "Video clip meets 720p and 50MB direct-upload thresholds.";

  return {
    recommended,
    reasons,
    targetMaxHeightPx: MAX_DIRECT_VIDEO_HEIGHT_PX,
    targetVideoCodec: "h264",
    targetAudioCodec: "aac",
    targetBitrateKbps: 2500,
    estimatedCompressedBytes,
    policyNote,
  };
}

function validateTenantId(tenantId: string): string {
  const trimmed = tenantId.trim();
  if (trimmed.length === 0) {
    throw new AvConsentError("UNAUTHORIZED", "Tenant ID is required.", 401);
  }
  return trimmed;
}

function validateClipInput(input: IngestClipInput): void {
  if (!input.explicitConsentGranted) {
    throw new AvConsentError(
      "CONSENT_REQUIRED",
      "Explicit participant consent is required before ingesting audio or video clips.",
      422
    );
  }
  if (input.consentPolicyVersion.trim().length === 0) {
    throw new AvConsentError(
      "CONSENT_REQUIRED",
      "Consent policy version is required before ingesting audio or video clips.",
      422
    );
  }
  if (input.participantId.trim().length === 0 || input.fileName.trim().length === 0) {
    throw new AvConsentError(
      "VALIDATION_ERROR",
      "participantId and fileName must be non-empty strings.",
      400
    );
  }
  if (
    !Number.isFinite(input.fileSizeBytes) ||
    input.fileSizeBytes <= 0 ||
    !Number.isFinite(input.durationMs) ||
    input.durationMs <= 0
  ) {
    throw new AvConsentError(
      "VALIDATION_ERROR",
      "fileSizeBytes and durationMs must be positive finite numbers.",
      400
    );
  }
  if (input.mimeType.trim().length === 0) {
    throw new AvConsentError("VALIDATION_ERROR", "mimeType is required.", 400);
  }
}

function normalizeSegment(clipId: string, segment: TranscriptSegmentInput, index: number): TranscriptSegment {
  const text = segment.text.trim();
  if (text.length === 0) {
    throw new AvConsentError(
      "INVALID_TRANSCRIPT",
      `Transcript segment at index ${index} must have non-empty text.`,
      400
    );
  }
  if (
    !Number.isFinite(segment.startMs) ||
    !Number.isFinite(segment.endMs) ||
    segment.startMs < 0 ||
    segment.endMs < segment.startMs
  ) {
    throw new AvConsentError(
      "INVALID_TRANSCRIPT",
      `Transcript segment at index ${index} has invalid timestamps.`,
      400
    );
  }

  const rawConfidence = segment.confidence ?? 0.95;
  if (!Number.isFinite(rawConfidence) || rawConfidence < 0 || rawConfidence > 1) {
    throw new AvConsentError(
      "INVALID_TRANSCRIPT",
      `Transcript segment at index ${index} confidence must be between 0 and 1.`,
      400
    );
  }

  const speaker = segment.speaker?.trim() ?? "";
  return {
    segmentId: `seg-${clipId}-${index + 1}`,
    clipId,
    startMs: segment.startMs,
    endMs: segment.endMs,
    text,
    speaker: speaker.length > 0 ? speaker : "participant",
    confidence: rawConfidence,
  };
}

function highlightSegmentText(text: string, queryTerms: string[]): string {
  const lower = text.toLowerCase();
  const spans: Array<{ start: number; end: number }> = [];

  for (const term of queryTerms) {
    let cursor = 0;
    while (cursor < lower.length) {
      const found = lower.indexOf(term, cursor);
      if (found < 0) {
        break;
      }
      spans.push({ start: found, end: found + term.length });
      cursor = found + term.length;
    }
  }

  if (spans.length === 0) {
    return text;
  }

  const sortedSpans = spans.toSorted((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const span of sortedSpans) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end) {
      previous.end = Math.max(previous.end, span.end);
    } else {
      merged.push({ start: span.start, end: span.end });
    }
  }

  let output = "";
  let offset = 0;
  for (const span of merged) {
    output += text.slice(offset, span.start);
    output += `<mark>${text.slice(span.start, span.end)}</mark>`;
    offset = span.end;
  }
  output += text.slice(offset);
  return output;
}

function scoreSegment(
  segmentText: string,
  segmentTokens: Set<string>,
  queryTerms: string[],
  normalizedQuery: string
): number {
  let matchedTerms = 0;
  for (const term of queryTerms) {
    if (segmentTokens.has(term) || segmentText.toLowerCase().includes(term)) {
      matchedTerms += 1;
    }
  }
  if (matchedTerms === 0) {
    return 0;
  }
  const phraseBonus = segmentText.toLowerCase().includes(normalizedQuery) ? 2 : 0;
  return matchedTerms * 10 + phraseBonus;
}

interface IndexedSegmentEntry {
  tenantId: string;
  clipId: string;
  transcriptId: string;
  participantId: string;
  language: string;
  segment: TranscriptSegment;
  tokens: Set<string>;
}

export class AvConsentTranscriptService {
  private readonly clips = new Map<string, AvClipRecord>();
  private readonly transcripts = new Map<string, TranscriptRecord>();
  private readonly searchIndex = new Map<string, IndexedSegmentEntry[]>();
  private sequence = 0;

  ingestClip(tenantId: string, input: IngestClipInput): AvClipRecord {
    const cleanTenantId = validateTenantId(tenantId);
    validateClipInput(input);

    this.sequence += 1;
    const nowIso = new Date().toISOString();
    const consentedAt = input.consentedAt?.trim() || nowIso;
    const clipId = `clip-${fnv1aHex(`${cleanTenantId}:${input.participantId}:${input.fileName}:${this.sequence}`)}`;

    const consent: ConsentRecord = {
      explicitConsentGranted: true,
      consentPolicyVersion: input.consentPolicyVersion.trim(),
      consentedAt,
      consentHash: fnv1aHex(
        `${cleanTenantId}|${input.participantId.trim()}|${input.consentPolicyVersion.trim()}|${consentedAt}`
      ),
    };

    const transcodeRecommendation = evaluateTranscodePolicy({
      mediaKind: input.mediaKind,
      fileSizeBytes: input.fileSizeBytes,
      videoHeightPx: input.videoHeightPx,
    });

    const safeName = sanitizeFileName(input.fileName);
    const storageRef: R08StorageReference = {
      provider: "r08-object-storage",
      bucket: DEFAULT_R08_BUCKET,
      objectKey: `tenants/${cleanTenantId}/r22-f67/clips/${clipId}/${safeName}`,
      contentHash: fnv1aHex(`${clipId}|${input.mimeType.trim()}|${input.fileSizeBytes}|${input.durationMs}`),
      mimeType: input.mimeType.trim(),
      sizeBytes: input.fileSizeBytes,
      encryption: "aes-256-gcm",
      uploadedAt: nowIso,
    };

    const record: AvClipRecord = {
      clipId,
      tenantId: cleanTenantId,
      participantId: input.participantId.trim(),
      studyId: input.studyId?.trim() || undefined,
      mediaKind: input.mediaKind,
      fileName: input.fileName.trim(),
      mimeType: input.mimeType.trim(),
      fileSizeBytes: input.fileSizeBytes,
      durationMs: input.durationMs,
      videoHeightPx: input.videoHeightPx,
      status: "ingested",
      consent,
      transcodeRecommendation,
      storageRef,
      createdAt: nowIso,
    };

    this.clips.set(clipId, record);
    return record;
  }

  getClip(tenantId: string, clipId: string): AvClipRecord {
    const cleanTenantId = validateTenantId(tenantId);
    const clip = this.clips.get(clipId);
    if (!clip) {
      throw new AvConsentError("NOT_FOUND", `Clip ${clipId} was not found.`, 404);
    }
    if (clip.tenantId !== cleanTenantId) {
      throw new AvConsentError("FORBIDDEN", "Cross-tenant clip access is forbidden.", 403);
    }
    return clip;
  }

  listClips(tenantId: string): AvClipRecord[] {
    const cleanTenantId = validateTenantId(tenantId);
    const matching: AvClipRecord[] = [];
    for (const clip of this.clips.values()) {
      if (clip.tenantId === cleanTenantId) {
        matching.push(clip);
      }
    }
    return matching.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  ingestTranscript(tenantId: string, input: IngestTranscriptInput): TranscriptRecord {
    const cleanTenantId = validateTenantId(tenantId);
    const clip = this.getClip(cleanTenantId, input.clipId);

    if (input.language.trim().length === 0) {
      throw new AvConsentError("INVALID_TRANSCRIPT", "Transcript language is required.", 400);
    }
    if (input.segments.length === 0) {
      throw new AvConsentError(
        "INVALID_TRANSCRIPT",
        "Transcript must include at least one timestamped segment.",
        400
      );
    }

    const sortedRaw = input.segments.toSorted((a, b) => a.startMs - b.startMs);
    const segments = sortedRaw.map((segment, index) => normalizeSegment(clip.clipId, segment, index));
    const fullText = segments.map((segment) => segment.text).join(" ");
    const wordCount = tokenizeText(fullText).length;
    const confidenceSum = segments.reduce((sum, segment) => sum + segment.confidence, 0);
    const averageConfidence = Number((confidenceSum / segments.length).toFixed(4));
    const ingestedAt = new Date().toISOString();
    const modelVersion = input.modelVersion?.trim() || DEFAULT_WHISPER_MODEL;

    const transcript: TranscriptRecord = {
      transcriptId: `tr-${fnv1aHex(`${cleanTenantId}:${clip.clipId}:${ingestedAt}`)}`,
      clipId: clip.clipId,
      tenantId: cleanTenantId,
      engine: "r10-whisper",
      modelVersion,
      language: input.language.trim().toLowerCase(),
      segments,
      fullText,
      wordCount,
      averageConfidence,
      ingestedAt,
    };

    this.transcripts.set(clip.clipId, transcript);
    this.clips.set(clip.clipId, { ...clip, status: "transcribed" });
    this.indexTranscript(clip, transcript);
    return transcript;
  }

  getTranscript(tenantId: string, clipId: string): TranscriptRecord | undefined {
    const cleanTenantId = validateTenantId(tenantId);
    this.getClip(cleanTenantId, clipId);
    return this.transcripts.get(clipId);
  }

  searchTranscripts(tenantId: string, query: TranscriptSearchQuery): TranscriptSearchResponse {
    const cleanTenantId = validateTenantId(tenantId);
    const normalizedQuery = query.query.trim().toLowerCase();
    const queryTerms = uniqueTokens(tokenizeText(normalizedQuery));

    if (query.clipId) {
      this.getClip(cleanTenantId, query.clipId);
    }

    if (queryTerms.length === 0) {
      return { query: query.query.trim(), total: 0, hits: [] };
    }

    const entries = this.searchIndex.get(cleanTenantId) ?? [];
    const hits = this.collectSearchHits(entries, query, queryTerms, normalizedQuery);
    const limit = Math.max(1, Math.min(query.limit ?? DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT));

    const sortedHits = hits.toSorted(
      (a, b) => b.score - a.score || a.startMs - b.startMs || a.segmentId.localeCompare(b.segmentId)
    );

    return {
      query: query.query.trim(),
      total: sortedHits.length,
      hits: sortedHits.slice(0, limit),
    };
  }

  private indexTranscript(clip: AvClipRecord, transcript: TranscriptRecord): void {
    const existing = this.searchIndex.get(clip.tenantId) ?? [];
    const retained = existing.filter((entry) => entry.clipId !== clip.clipId);

    for (const segment of transcript.segments) {
      retained.push({
        tenantId: clip.tenantId,
        clipId: clip.clipId,
        transcriptId: transcript.transcriptId,
        participantId: clip.participantId,
        language: transcript.language,
        segment,
        tokens: new Set(tokenizeText(segment.text)),
      });
    }

    this.searchIndex.set(clip.tenantId, retained);
  }

  private collectSearchHits(
    entries: IndexedSegmentEntry[],
    query: TranscriptSearchQuery,
    queryTerms: string[],
    normalizedQuery: string
  ): TranscriptSearchHit[] {
    const hits: TranscriptSearchHit[] = [];
    const languageFilter = query.language?.trim().toLowerCase();

    for (const entry of entries) {
      if (query.clipId && entry.clipId !== query.clipId) {
        continue;
      }
      if (query.participantId && entry.participantId !== query.participantId) {
        continue;
      }
      if (languageFilter && entry.language !== languageFilter) {
        continue;
      }

      const score = scoreSegment(entry.segment.text, entry.tokens, queryTerms, normalizedQuery);
      if (score <= 0) {
        continue;
      }

      hits.push({
        clipId: entry.clipId,
        transcriptId: entry.transcriptId,
        participantId: entry.participantId,
        segmentId: entry.segment.segmentId,
        startMs: entry.segment.startMs,
        endMs: entry.segment.endMs,
        speaker: entry.segment.speaker,
        language: entry.language,
        text: entry.segment.text,
        highlightSnippet: highlightSegmentText(entry.segment.text, queryTerms),
        score,
      });
    }

    return hits;
  }
}

export function createAvConsentTranscriptService(): AvConsentTranscriptService {
  return new AvConsentTranscriptService();
}
