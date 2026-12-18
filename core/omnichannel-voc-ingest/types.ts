export const VOC_CHANNELS = [
  "app_store",
  "play_store",
  "g2",
  "trustpilot",
  "chatwoot_r21",
  "intercom",
  "zendesk",
  "slack",
  "email",
  "in_app_survey",
] as const;

export type VocChannel = (typeof VOC_CHANNELS)[number];

export type VocChannelCategory = "app_review" | "review_site" | "support_desk" | "messaging" | "survey";

export type VocSentimentHint = "positive" | "neutral" | "negative" | "unknown";

export type R24UrgencyTier = "critical" | "high" | "medium" | "low";

export interface RawFeedbackEnvelope {
  source: VocChannel;
  payload: Record<string, unknown>;
  connectorId?: string;
  receivedAt?: string;
}

export interface NormalizedAuthor {
  id: string | null;
  name: string | null;
  handle: string | null;
  email: string | null;
}

export interface R38R24EnrichmentPayload {
  r38ThemeHints: string[];
  r24PriorityScore: number;
  r24UrgencyTier: R24UrgencyTier;
  sentimentHint: VocSentimentHint;
  channelCategory: VocChannelCategory;
  schemaDriftFlag: boolean;
}

export interface CanonicalVocRecord {
  id: string;
  tenantId: string;
  source: VocChannel;
  externalId: string | null;
  dedupeFingerprint: string;
  title: string | null;
  body: string;
  normalizedText: string;
  rating: number | null;
  ratingRaw: number | null;
  author: NormalizedAuthor;
  occurredAt: string;
  ingestedAt: string;
  locale: string | null;
  tags: string[];
  schemaDriftDetected: boolean;
  unmappedAttributes: Record<string, unknown>;
  enrichment: R38R24EnrichmentPayload;
  connectorId: string;
}

export type IngestAuditOutcome = "ingested" | "deduplicated";

export interface IngestAuditEntry {
  auditId: string;
  tenantId: string;
  source: VocChannel;
  connectorId: string;
  dedupeFingerprint: string;
  recordId: string;
  outcome: IngestAuditOutcome;
  schemaDriftDetected: boolean;
  unmappedKeys: string[];
  timestamp: string;
}

export interface ChannelSummaryStats {
  source: VocChannel;
  totalRecords: number;
  duplicateReplays: number;
  schemaDriftCount: number;
  averageRating: number | null;
  criticalCount: number;
  latestOccurredAt: string | null;
}

export interface IngestBatchInput {
  tenantId: string;
  items: RawFeedbackEnvelope[];
}

export interface IngestBatchResult {
  tenantId: string;
  processedCount: number;
  ingestedCount: number;
  deduplicatedCount: number;
  schemaDriftCount: number;
  records: CanonicalVocRecord[];
  auditEntries: IngestAuditEntry[];
  channelSummary: ChannelSummaryStats[];
}

export interface QueryVocOptions {
  tenantId: string;
  source?: VocChannel;
  onlySchemaDrift?: boolean;
  minPriorityScore?: number;
}
