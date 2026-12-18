import { VOC_CHANNELS } from "./types";
import type {
  CanonicalVocRecord,
  ChannelSummaryStats,
  IngestAuditEntry,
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

const VOC_CHANNEL_SET: ReadonlySet<string> = new Set(VOC_CHANNELS);

const EXTERNAL_ID_KEYS = [
  "externalId",
  "external_id",
  "reviewId",
  "review_id",
  "ticketId",
  "ticket_id",
  "messageId",
  "message_id",
  "conversationId",
  "conversation_id",
  "id",
  "ts",
] as const;

const TITLE_KEYS = ["title", "subject", "headline", "summary"] as const;

const BODY_KEYS = [
  "body",
  "text",
  "content",
  "message",
  "comment",
  "review",
  "feedback",
  "description",
  "verbatim",
  "response",
] as const;

const RATING_KEYS = ["rating", "score", "stars", "starRating", "star_rating", "nps", "csat"] as const;

const AUTHOR_ID_KEYS = [
  "authorId",
  "author_id",
  "userId",
  "user_id",
  "customerId",
  "customer_id",
  "senderId",
  "sender_id",
] as const;

const AUTHOR_NAME_KEYS = [
  "authorName",
  "author_name",
  "author",
  "userName",
  "user_name",
  "customerName",
  "customer_name",
  "sender",
  "fromName",
  "from_name",
] as const;

const AUTHOR_HANDLE_KEYS = [
  "authorHandle",
  "author_handle",
  "handle",
  "username",
  "slackUser",
  "slack_user",
] as const;

const AUTHOR_EMAIL_KEYS = [
  "authorEmail",
  "author_email",
  "email",
  "from",
  "senderEmail",
  "sender_email",
  "requester_email",
  "requesterEmail",
] as const;

const TIMESTAMP_KEYS = [
  "occurredAt",
  "occurred_at",
  "createdAt",
  "created_at",
  "timestamp",
  "date",
  "submittedAt",
  "submitted_at",
  "sentAt",
  "sent_at",
] as const;

const LOCALE_KEYS = ["locale", "language", "lang"] as const;
const TAG_KEYS = ["tags", "labels", "categories"] as const;
const NESTED_AUTHOR_OBJECT_KEYS = ["author", "user", "sender", "customer"] as const;

const KNOWN_NESTED_AUTHOR_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "displayName",
  "display_name",
  "handle",
  "username",
  "email",
]);

const KNOWN_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  ...EXTERNAL_ID_KEYS,
  ...TITLE_KEYS,
  ...BODY_KEYS,
  ...RATING_KEYS,
  ...AUTHOR_ID_KEYS,
  ...AUTHOR_NAME_KEYS,
  ...AUTHOR_HANDLE_KEYS,
  ...AUTHOR_EMAIL_KEYS,
  ...TIMESTAMP_KEYS,
  ...LOCALE_KEYS,
  ...TAG_KEYS,
  ...NESTED_AUTHOR_OBJECT_KEYS,
]);

const THEME_RULES: ReadonlyArray<{ theme: string; keywords: readonly string[] }> = [
  {
    theme: "billing",
    keywords: ["billing", "invoice", "charge", "refund", "price", "pricing", "subscription"],
  },
  { theme: "performance", keywords: ["slow", "latency", "lag", "freeze", "speed", "timeout", "performance"] },
  {
    theme: "reliability",
    keywords: ["crash", "broken", "bug", "error", "outage", "down", "fail", "data loss"],
  },
  { theme: "onboarding", keywords: ["setup", "onboarding", "install", "getting started", "signup", "login"] },
  { theme: "support", keywords: ["support", "agent", "ticket", "response time", "helpdesk", "escalation"] },
  { theme: "security", keywords: ["security", "breach", "permission", "sso", "mfa", "auth", "privacy"] },
  { theme: "ux", keywords: ["ui", "ux", "confusing", "navigation", "interface", "layout", "design"] },
];

const CRITICAL_KEYWORDS = [
  "outage",
  "data loss",
  "security",
  "breach",
  "crash",
  "refund",
  "urgent",
  "broken",
  "unusable",
] as const;

const POSITIVE_KEYWORDS = [
  "love",
  "great",
  "awesome",
  "excellent",
  "helpful",
  "smooth",
  "fast",
  "intuitive",
] as const;

const NEGATIVE_KEYWORDS = [
  "terrible",
  "horrible",
  "worst",
  "crash",
  "broken",
  "bug",
  "slow",
  "refund",
  "frustrating",
  "unusable",
  "error",
] as const;

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function fnv1aHex(input: string): string {
  const high = fnv1a32(input, 0x811c9dc5);
  const low = fnv1a32(`${input.length}:${input}`, 0x050c5d1f);
  return `${high}${low}`;
}

export function isVocChannel(value: unknown): value is VocChannel {
  return typeof value === "string" && VOC_CHANNEL_SET.has(value);
}

export function normalizeFeedbackText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/g, " ")
    .replaceAll(/[^\p{L}\p{N}\s]/gu, "")
    .trim();
}

export function computeDedupeFingerprint(
  source: VocChannel,
  externalId: string | null,
  normalizedText: string,
  occurredAt: string
): string {
  if (externalId && externalId.trim().length > 0) {
    return fnv1aHex(`ext|${source}|${externalId.trim()}`);
  }
  return fnv1aHex(`txt|${source}|${normalizedText}|${occurredAt}`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFirstString(payload: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    } else if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return null;
}

function extractRating(payload: Record<string, unknown>): {
  rating: number | null;
  ratingRaw: number | null;
} {
  for (const key of RATING_KEYS) {
    const rawValue = payload[key];
    let numeric: number | null = null;
    if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      numeric = rawValue;
    } else if (typeof rawValue === "string" && rawValue.trim().length > 0) {
      const parsed = Number.parseFloat(rawValue.trim());
      if (Number.isFinite(parsed)) {
        numeric = parsed;
      }
    }

    if (numeric !== null) {
      if (key === "nps" && numeric >= 0 && numeric <= 10) {
        const scaled = Math.round((1 + (numeric / 10) * 4) * 100) / 100;
        return { rating: scaled, ratingRaw: numeric };
      }
      if (numeric > 5 && numeric <= 100) {
        const scaled = Math.round((1 + (numeric / 100) * 4) * 100) / 100;
        return { rating: scaled, ratingRaw: numeric };
      }
      const clamped = Math.max(1, Math.min(5, Math.round(numeric * 100) / 100));
      return { rating: clamped, ratingRaw: numeric };
    }
  }
  return { rating: null, ratingRaw: null };
}

function normalizeTimestamp(payload: Record<string, unknown>, fallbackIso: string): string {
  for (const key of TIMESTAMP_KEYS) {
    const rawValue = payload[key];
    if (typeof rawValue === "string" && rawValue.trim().length > 0) {
      const parsed = Date.parse(rawValue.trim());
      if (!Number.isNaN(parsed)) {
        return new Date(parsed).toISOString();
      }
    } else if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      const ms = rawValue < 1_000_000_000_000 ? rawValue * 1000 : rawValue;
      const date = new Date(ms);
      if (!Number.isNaN(date.getTime())) {
        return date.toISOString();
      }
    }
  }
  return fallbackIso;
}

function extractTags(payload: Record<string, unknown>): string[] {
  const result = new Set<string>();
  for (const key of TAG_KEYS) {
    const rawValue = payload[key];
    if (Array.isArray(rawValue)) {
      for (const entry of rawValue) {
        if (typeof entry === "string" && entry.trim().length > 0) {
          result.add(entry.trim().toLowerCase());
        }
      }
    } else if (typeof rawValue === "string" && rawValue.trim().length > 0) {
      for (const part of rawValue.split(",")) {
        const trimmed = part.trim().toLowerCase();
        if (trimmed.length > 0) {
          result.add(trimmed);
        }
      }
    }
  }
  return Array.from(result).toSorted((a, b) => a.localeCompare(b));
}

function extractAuthorAndNestedDrift(payload: Record<string, unknown>): {
  author: NormalizedAuthor;
  nestedUnmapped: Record<string, unknown>;
} {
  let id = readFirstString(payload, AUTHOR_ID_KEYS);
  let name = readFirstString(payload, AUTHOR_NAME_KEYS);
  let handle = readFirstString(payload, AUTHOR_HANDLE_KEYS);
  let email = readFirstString(payload, AUTHOR_EMAIL_KEYS);
  const nestedUnmapped: Record<string, unknown> = {};

  for (const key of NESTED_AUTHOR_OBJECT_KEYS) {
    const candidate = payload[key];
    if (isPlainRecord(candidate)) {
      if (!id && typeof candidate.id === "string" && candidate.id.trim().length > 0) {
        id = candidate.id.trim();
      }
      if (!name) {
        const nestedName = readFirstString(candidate, ["name", "displayName", "display_name"]);
        if (nestedName) {
          name = nestedName;
        }
      }
      if (!handle) {
        const nestedHandle = readFirstString(candidate, ["handle", "username"]);
        if (nestedHandle) {
          handle = nestedHandle;
        }
      }
      if (!email && typeof candidate.email === "string" && candidate.email.trim().length > 0) {
        email = candidate.email.trim();
      }
      for (const [nestedKey, nestedValue] of Object.entries(candidate)) {
        if (!KNOWN_NESTED_AUTHOR_FIELDS.has(nestedKey)) {
          nestedUnmapped[`${key}.${nestedKey}`] = nestedValue;
        }
      }
    }
  }

  return {
    author: { id, name, handle, email },
    nestedUnmapped,
  };
}

function resolveChannelCategory(source: VocChannel): VocChannelCategory {
  switch (source) {
    case "app_store":
    case "play_store": {
      return "app_review";
    }
    case "g2":
    case "trustpilot": {
      return "review_site";
    }
    case "chatwoot_r21":
    case "intercom":
    case "zendesk": {
      return "support_desk";
    }
    case "slack":
    case "email": {
      return "messaging";
    }
    case "in_app_survey": {
      return "survey";
    }
    default: {
      throw new Error(`Unsupported VoC channel: ${String(source)}`);
    }
  }
}

function getChannelPriorityWeight(category: VocChannelCategory): number {
  switch (category) {
    case "support_desk": {
      return 24;
    }
    case "app_review": {
      return 20;
    }
    case "review_site": {
      return 18;
    }
    case "messaging": {
      return 16;
    }
    case "survey": {
      return 14;
    }
    default: {
      throw new Error(`Unsupported VoC channel category: ${String(category)}`);
    }
  }
}

function inferSentiment(rating: number | null, normalizedText: string): VocSentimentHint {
  if (rating !== null) {
    if (rating >= 4) {
      return "positive";
    }
    if (rating <= 2) {
      return "negative";
    }
    return "neutral";
  }

  let positiveHits = 0;
  let negativeHits = 0;

  for (const keyword of POSITIVE_KEYWORDS) {
    if (normalizedText.includes(keyword)) {
      positiveHits += 1;
    }
  }
  for (const keyword of NEGATIVE_KEYWORDS) {
    if (normalizedText.includes(keyword)) {
      negativeHits += 1;
    }
  }

  if (negativeHits > positiveHits) {
    return "negative";
  }
  if (positiveHits > negativeHits) {
    return "positive";
  }
  if (normalizedText.length > 0) {
    return "neutral";
  }
  return "unknown";
}

function inferThemes(normalizedText: string): string[] {
  const matched: string[] = [];
  for (const rule of THEME_RULES) {
    const hasMatch = rule.keywords.some((kw) => normalizedText.includes(kw));
    if (hasMatch) {
      matched.push(rule.theme);
    }
  }
  if (matched.length === 0) {
    return ["general"];
  }
  return matched.toSorted((a, b) => a.localeCompare(b));
}

function resolveUrgencyTier(priorityScore: number): R24UrgencyTier {
  if (priorityScore >= 80) {
    return "critical";
  }
  if (priorityScore >= 60) {
    return "high";
  }
  if (priorityScore >= 35) {
    return "medium";
  }
  return "low";
}

function buildR38R24Enrichment(
  source: VocChannel,
  rating: number | null,
  normalizedText: string,
  schemaDriftDetected: boolean
): R38R24EnrichmentPayload {
  const channelCategory = resolveChannelCategory(source);
  const sentimentHint = inferSentiment(rating, normalizedText);
  const r38ThemeHints = inferThemes(normalizedText);

  let score = getChannelPriorityWeight(channelCategory);

  if (rating !== null) {
    score += Math.round((5 - rating) * 11);
  } else if (sentimentHint === "negative") {
    score += 32;
  } else if (sentimentHint === "neutral") {
    score += 12;
  }

  let criticalHits = 0;
  for (const keyword of CRITICAL_KEYWORDS) {
    if (normalizedText.includes(keyword)) {
      criticalHits += 1;
    }
  }
  score += Math.min(30, criticalHits * 15);

  if (schemaDriftDetected) {
    score += 4;
  }

  const boundedScore = Math.max(0, Math.min(100, score));
  const r24UrgencyTier = resolveUrgencyTier(boundedScore);

  return {
    r38ThemeHints,
    r24PriorityScore: boundedScore,
    r24UrgencyTier,
    sentimentHint,
    channelCategory,
    schemaDriftFlag: schemaDriftDetected,
  };
}

interface TenantStore {
  recordsByFingerprint: Map<string, CanonicalVocRecord>;
  auditLog: IngestAuditEntry[];
  duplicateCountsByChannel: Map<VocChannel, number>;
}

export class OmnichannelVocIngestService {
  private readonly tenants = new Map<string, TenantStore>();

  private getOrCreateTenantStore(tenantId: string): TenantStore {
    const existing = this.tenants.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantStore = {
      recordsByFingerprint: new Map<string, CanonicalVocRecord>(),
      auditLog: [],
      duplicateCountsByChannel: new Map<VocChannel, number>(),
    };
    this.tenants.set(tenantId, created);
    return created;
  }

  normalizeEnvelope(tenantId: string, envelope: RawFeedbackEnvelope, nowIso?: string): CanonicalVocRecord {
    const trimmedTenant = tenantId.trim();
    if (trimmedTenant.length === 0) {
      throw new Error("tenantId is required");
    }
    if (!isVocChannel(envelope.source)) {
      throw new Error(`Unsupported VoC channel: ${String(envelope.source)}`);
    }

    const ingestedAt = nowIso ?? envelope.receivedAt ?? new Date().toISOString();
    const payload = isPlainRecord(envelope.payload) ? envelope.payload : {};

    const externalId = readFirstString(payload, EXTERNAL_ID_KEYS);
    const title = readFirstString(payload, TITLE_KEYS);
    const extractedBody = readFirstString(payload, BODY_KEYS);
    const body = extractedBody ?? title ?? "";
    const normalizedText = normalizeFeedbackText(`${title ?? ""} ${body}`);
    const { rating, ratingRaw } = extractRating(payload);
    const occurredAt = normalizeTimestamp(payload, ingestedAt);
    const locale = readFirstString(payload, LOCALE_KEYS);
    const tags = extractTags(payload);
    const { author, nestedUnmapped } = extractAuthorAndNestedDrift(payload);

    const unmappedAttributes: Record<string, unknown> = { ...nestedUnmapped };
    for (const [key, value] of Object.entries(payload)) {
      if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
        unmappedAttributes[key] = value;
      }
    }

    const schemaDriftDetected = Object.keys(unmappedAttributes).length > 0;
    const dedupeFingerprint = computeDedupeFingerprint(
      envelope.source,
      externalId,
      normalizedText,
      occurredAt
    );
    const id = `voc_${fnv1aHex(`${trimmedTenant}|${dedupeFingerprint}`)}`;
    const connectorId =
      envelope.connectorId && envelope.connectorId.trim().length > 0
        ? envelope.connectorId.trim()
        : `connector_${envelope.source}`;

    const enrichment = buildR38R24Enrichment(envelope.source, rating, normalizedText, schemaDriftDetected);

    return {
      id,
      tenantId: trimmedTenant,
      source: envelope.source,
      externalId,
      dedupeFingerprint,
      title,
      body,
      normalizedText,
      rating,
      ratingRaw,
      author,
      occurredAt,
      ingestedAt,
      locale,
      tags,
      schemaDriftDetected,
      unmappedAttributes,
      enrichment,
      connectorId,
    };
  }

  ingestBatch(input: IngestBatchInput): IngestBatchResult {
    const trimmedTenant = input.tenantId.trim();
    if (trimmedTenant.length === 0) {
      throw new Error("tenantId is required");
    }

    const store = this.getOrCreateTenantStore(trimmedTenant);
    const records: CanonicalVocRecord[] = [];
    const auditEntries: IngestAuditEntry[] = [];
    let ingestedCount = 0;
    let deduplicatedCount = 0;
    let schemaDriftCount = 0;

    for (const envelope of input.items) {
      const nowIso = envelope.receivedAt ?? new Date().toISOString();
      const candidate = this.normalizeEnvelope(trimmedTenant, envelope, nowIso);
      const existing = store.recordsByFingerprint.get(candidate.dedupeFingerprint);

      if (existing) {
        deduplicatedCount += 1;
        const prevDupes = store.duplicateCountsByChannel.get(candidate.source) ?? 0;
        store.duplicateCountsByChannel.set(candidate.source, prevDupes + 1);

        const auditEntry: IngestAuditEntry = {
          auditId: `aud_${fnv1aHex(`${trimmedTenant}|${candidate.dedupeFingerprint}|dedup|${store.auditLog.length}`)}`,
          tenantId: trimmedTenant,
          source: candidate.source,
          connectorId: candidate.connectorId,
          dedupeFingerprint: candidate.dedupeFingerprint,
          recordId: existing.id,
          outcome: "deduplicated",
          schemaDriftDetected: candidate.schemaDriftDetected,
          unmappedKeys: Object.keys(candidate.unmappedAttributes).toSorted((a, b) => a.localeCompare(b)),
          timestamp: nowIso,
        };
        store.auditLog.push(auditEntry);
        auditEntries.push(auditEntry);
        records.push(existing);
      } else {
        ingestedCount += 1;
        if (candidate.schemaDriftDetected) {
          schemaDriftCount += 1;
        }
        store.recordsByFingerprint.set(candidate.dedupeFingerprint, candidate);

        const auditEntry: IngestAuditEntry = {
          auditId: `aud_${fnv1aHex(`${trimmedTenant}|${candidate.dedupeFingerprint}|ing|${store.auditLog.length}`)}`,
          tenantId: trimmedTenant,
          source: candidate.source,
          connectorId: candidate.connectorId,
          dedupeFingerprint: candidate.dedupeFingerprint,
          recordId: candidate.id,
          outcome: "ingested",
          schemaDriftDetected: candidate.schemaDriftDetected,
          unmappedKeys: Object.keys(candidate.unmappedAttributes).toSorted((a, b) => a.localeCompare(b)),
          timestamp: nowIso,
        };
        store.auditLog.push(auditEntry);
        auditEntries.push(auditEntry);
        records.push(candidate);
      }
    }

    return {
      tenantId: trimmedTenant,
      processedCount: input.items.length,
      ingestedCount,
      deduplicatedCount,
      schemaDriftCount,
      records,
      auditEntries,
      channelSummary: this.getChannelSummary(trimmedTenant),
    };
  }

  listRecords(options: QueryVocOptions): CanonicalVocRecord[] {
    const store = this.tenants.get(options.tenantId.trim());
    if (!store) {
      return [];
    }

    const filtered: CanonicalVocRecord[] = [];
    for (const record of store.recordsByFingerprint.values()) {
      if (options.source && record.source !== options.source) {
        continue;
      }
      if (options.onlySchemaDrift && !record.schemaDriftDetected) {
        continue;
      }
      if (
        options.minPriorityScore !== undefined &&
        record.enrichment.r24PriorityScore < options.minPriorityScore
      ) {
        continue;
      }
      filtered.push(record);
    }

    return filtered.toSorted((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }

  getRecordById(tenantId: string, recordId: string): CanonicalVocRecord | null {
    const store = this.tenants.get(tenantId.trim());
    if (!store) {
      return null;
    }
    for (const record of store.recordsByFingerprint.values()) {
      if (record.id === recordId) {
        return record;
      }
    }
    return null;
  }

  getAuditLog(tenantId: string, source?: VocChannel): IngestAuditEntry[] {
    const store = this.tenants.get(tenantId.trim());
    if (!store) {
      return [];
    }
    if (!source) {
      return [...store.auditLog];
    }
    return store.auditLog.filter((entry) => entry.source === source);
  }

  getChannelSummary(tenantId: string): ChannelSummaryStats[] {
    const store = this.tenants.get(tenantId.trim());
    if (!store) {
      return [];
    }

    const grouped = new Map<
      VocChannel,
      {
        totalRecords: number;
        schemaDriftCount: number;
        ratingSum: number;
        ratingCount: number;
        criticalCount: number;
        latestOccurredAt: string | null;
      }
    >();

    for (const record of store.recordsByFingerprint.values()) {
      const current = grouped.get(record.source) ?? {
        totalRecords: 0,
        schemaDriftCount: 0,
        ratingSum: 0,
        ratingCount: 0,
        criticalCount: 0,
        latestOccurredAt: null,
      };
      current.totalRecords += 1;
      if (record.schemaDriftDetected) {
        current.schemaDriftCount += 1;
      }
      if (record.rating !== null) {
        current.ratingSum += record.rating;
        current.ratingCount += 1;
      }
      if (record.enrichment.r24UrgencyTier === "critical") {
        current.criticalCount += 1;
      }
      if (
        current.latestOccurredAt === null ||
        record.occurredAt.localeCompare(current.latestOccurredAt) > 0
      ) {
        current.latestOccurredAt = record.occurredAt;
      }
      grouped.set(record.source, current);
    }

    const summaries: ChannelSummaryStats[] = [];
    for (const [source, agg] of grouped.entries()) {
      summaries.push({
        source,
        totalRecords: agg.totalRecords,
        duplicateReplays: store.duplicateCountsByChannel.get(source) ?? 0,
        schemaDriftCount: agg.schemaDriftCount,
        averageRating: agg.ratingCount > 0 ? Math.round((agg.ratingSum / agg.ratingCount) * 100) / 100 : null,
        criticalCount: agg.criticalCount,
        latestOccurredAt: agg.latestOccurredAt,
      });
    }

    return summaries.toSorted((a, b) => a.source.localeCompare(b.source));
  }

  clearTenant(tenantId: string): void {
    this.tenants.delete(tenantId.trim());
  }

  clearAll(): void {
    this.tenants.clear();
  }
}

export function createOmnichannelVocIngestService(): OmnichannelVocIngestService {
  return new OmnichannelVocIngestService();
}
