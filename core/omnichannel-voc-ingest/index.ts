export {
  OmnichannelVocIngestService,
  computeDedupeFingerprint,
  createOmnichannelVocIngestService,
  fnv1aHex,
  isVocChannel,
  normalizeFeedbackText,
} from "./service";

export { VOC_CHANNELS } from "./types";

export type {
  CanonicalVocRecord,
  ChannelSummaryStats,
  IngestAuditEntry,
  IngestAuditOutcome,
  IngestBatchInput,
  IngestBatchResult,
  NormalizedAuthor,
  QueryVocOptions,
  R24UrgencyTier,
  R38R24EnrichmentPayload,
  RawFeedbackEnvelope,
  VocChannel,
  VocChannelCategory,
  VocSentimentHint,
} from "./types";
