export type MediaKind = "audio" | "video";

export type ClipStatus = "ingested" | "transcribed";

export type TranscodeReason = "EXCEEDS_50MB_LIMIT" | "EXCEEDS_720P_HEIGHT";

export type AvConsentErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CONSENT_REQUIRED"
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "INVALID_TRANSCRIPT";

export interface ConsentRecord {
  explicitConsentGranted: boolean;
  consentPolicyVersion: string;
  consentedAt: string;
  consentHash: string;
}

export interface TranscodePolicyInput {
  mediaKind: MediaKind;
  fileSizeBytes: number;
  videoHeightPx?: number;
}

export interface TranscodeRecommendation {
  recommended: boolean;
  reasons: TranscodeReason[];
  targetMaxHeightPx: number;
  targetVideoCodec: "h264" | "none";
  targetAudioCodec: "aac";
  targetBitrateKbps: number;
  estimatedCompressedBytes: number;
  policyNote: string;
}

export interface R08StorageReference {
  provider: "r08-object-storage";
  bucket: string;
  objectKey: string;
  contentHash: string;
  mimeType: string;
  sizeBytes: number;
  encryption: "aes-256-gcm";
  uploadedAt: string;
}

export interface IngestClipInput {
  participantId: string;
  studyId?: string;
  mediaKind: MediaKind;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationMs: number;
  videoHeightPx?: number;
  explicitConsentGranted: boolean;
  consentPolicyVersion: string;
  consentedAt?: string;
}

export interface AvClipRecord {
  clipId: string;
  tenantId: string;
  participantId: string;
  studyId?: string;
  mediaKind: MediaKind;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationMs: number;
  videoHeightPx?: number;
  status: ClipStatus;
  consent: ConsentRecord;
  transcodeRecommendation: TranscodeRecommendation;
  storageRef: R08StorageReference;
  createdAt: string;
}

export interface TranscriptSegmentInput {
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
  confidence?: number;
}

export interface TranscriptSegment {
  segmentId: string;
  clipId: string;
  startMs: number;
  endMs: number;
  text: string;
  speaker: string;
  confidence: number;
}

export interface IngestTranscriptInput {
  clipId: string;
  language: string;
  modelVersion?: string;
  segments: TranscriptSegmentInput[];
}

export interface TranscriptRecord {
  transcriptId: string;
  clipId: string;
  tenantId: string;
  engine: "r10-whisper";
  modelVersion: string;
  language: string;
  segments: TranscriptSegment[];
  fullText: string;
  wordCount: number;
  averageConfidence: number;
  ingestedAt: string;
}

export interface TranscriptSearchQuery {
  query: string;
  clipId?: string;
  participantId?: string;
  language?: string;
  limit?: number;
}

export interface TranscriptSearchHit {
  clipId: string;
  transcriptId: string;
  participantId: string;
  segmentId: string;
  startMs: number;
  endMs: number;
  speaker: string;
  language: string;
  text: string;
  highlightSnippet: string;
  score: number;
}

export interface TranscriptSearchResponse {
  query: string;
  total: number;
  hits: TranscriptSearchHit[];
}
