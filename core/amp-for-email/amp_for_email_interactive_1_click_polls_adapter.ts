import {
  type AmpPollVoteEvent,
  F06_FALLBACK_BUDGET_MS,
  type FederatedPollSourceName,
  type PlannedSourceStep,
  type QueryPredicate,
  type RankedSourceItem,
  SES1_READ_CACHE_TTL_MS,
  canonicalJsonStringify,
  createBitset,
  extractSetBits,
  intersectBitsets,
  popcountBitset,
  setBit,
  sha256Hex,
} from "./amp_for_email_interactive_1_click_polls_schema";

export type PoolCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface IndexedPollDocument {
  readonly docId: string;
  readonly tenantId: string;
  readonly pollId: string;
  readonly optionId: string;
  readonly campaignId: string;
  readonly segmentId: string;
  readonly channel: "amp_gmail" | "amp_yahoo" | "amp_mailru" | "html_fallback";
  readonly verifiedAmp: boolean;
  readonly locale: string;
  readonly submittedAtMs: number;
  readonly baseScore: number;
  readonly source: FederatedPollSourceName;
  readonly summaryText: string;
}

export interface SourceFetchResult {
  readonly source: FederatedPollSourceName;
  readonly items: readonly RankedSourceItem[];
  readonly documentsById: ReadonlyMap<string, IndexedPollDocument>;
  readonly bitmapBytes: number;
  readonly prefilterMatchedCount: number;
  readonly cacheHit: boolean;
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
}

export type FormbricksPoolFetcher = (params: {
  readonly tenantId: string;
  readonly pollId: string;
  readonly source: FederatedPollSourceName;
  readonly queryText: string;
  readonly pushedPredicates: readonly QueryPredicate[];
}) => Promise<readonly IndexedPollDocument[]>;

export interface AmpForEmailAdapterOptions {
  readonly poolFetcher?: FormbricksPoolFetcher;
  readonly poolTimeoutMs?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitCooldownMs?: number;
  readonly readCacheTtlMs?: number;
  readonly nowMs?: () => number;
}

interface CacheEntry {
  readonly expiresAtMs: number;
  readonly result: SourceFetchResult;
}

function matchesSinglePredicate(doc: IndexedPollDocument, predicate: QueryPredicate): boolean {
  const { field, operator, value } = predicate;
  if (field === "created_after_ms") {
    return typeof value === "number" && doc.submittedAtMs >= value;
  }
  if (field === "verified_amp") {
    return typeof value === "boolean" && doc.verifiedAmp === value;
  }
  const fieldValue = getStringFieldValue(doc, field);
  if (operator === "in" && Array.isArray(value)) {
    return value.includes(fieldValue);
  }
  return typeof value === "string" && fieldValue === value;
}

function getStringFieldValue(
  doc: IndexedPollDocument,
  field: Exclude<QueryPredicate["field"], "created_after_ms" | "verified_amp">
): string {
  switch (field) {
    case "poll_id":
      return doc.pollId;
    case "option_id":
      return doc.optionId;
    case "campaign_id":
      return doc.campaignId;
    case "channel":
      return doc.channel;
    case "segment_id":
      return doc.segmentId;
    default:
      return doc.locale;
  }
}

function buildPredicateBitset(docs: readonly IndexedPollDocument[], predicate: QueryPredicate): Uint32Array {
  const bitset = createBitset(docs.length);
  for (let i = 0; i < docs.length; i += 1) {
    if (matchesSinglePredicate(docs[i], predicate)) {
      setBit(bitset, i);
    }
  }
  return bitset;
}

function computeQueryOverlapBonus(doc: IndexedPollDocument, queryTokens: readonly string[]): number {
  if (queryTokens.length === 0) {
    return 0;
  }
  const haystack =
    `${doc.pollId} ${doc.optionId} ${doc.campaignId} ${doc.segmentId} ${doc.channel} ${doc.summaryText}`.toLowerCase();
  let matched = 0;
  for (const token of queryTokens) {
    if (token.length > 0 && haystack.includes(token)) {
      matched += 1;
    }
  }
  return (matched / queryTokens.length) * 0.5;
}

function rankDocuments(docs: readonly IndexedPollDocument[], queryText: string): readonly RankedSourceItem[] {
  const queryTokens = queryText
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((token) => token.length >= 2);

  const scored = docs.map((doc) => ({
    docId: doc.docId,
    score: doc.baseScore + computeQueryOverlapBonus(doc, queryTokens) + (doc.verifiedAmp ? 0.15 : 0),
    submittedAtMs: doc.submittedAtMs,
  }));

  const ordered = scored.toSorted((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.submittedAtMs !== a.submittedAtMs) {
      return b.submittedAtMs - a.submittedAtMs;
    }
    return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
  });

  return ordered.map((item, idx) => ({
    docId: item.docId,
    rank: idx + 1,
  }));
}

function createSeedDocumentsForPoll(
  tenantId: string,
  pollId: string,
  source: FederatedPollSourceName
): IndexedPollDocument[] {
  const channels: readonly IndexedPollDocument["channel"][] = [
    "amp_gmail",
    "amp_yahoo",
    "amp_mailru",
    "html_fallback",
  ];
  const options = ["opt_yes", "opt_no", "opt_maybe", "opt_priority"] as const;
  const segments = ["enterprise", "growth", "self_serve", "general"] as const;
  const locales = ["en-US", "de-DE", "fr-FR", "en-GB"] as const;

  const docs: IndexedPollDocument[] = [];
  for (let i = 0; i < 6; i += 1) {
    const optionId = options[i % options.length];
    const channel = channels[i % channels.length];
    const segmentId = segments[i % segments.length];
    const locale = locales[i % locales.length];
    const verifiedAmp = channel !== "html_fallback";
    const docId = `doc_${pollId}_${String(i + 1).padStart(2, "0")}`;
    const baseScore = Number((1.0 - i * 0.08 + (source === "amp_email_votes" ? 0.2 : 0.1)).toFixed(4));
    docs.push({
      docId,
      tenantId,
      pollId,
      optionId,
      campaignId: `camp_${pollId}_q1`,
      segmentId,
      channel,
      verifiedAmp,
      locale,
      submittedAtMs: 1_760_000_000_000 + i * 60_000,
      baseScore,
      source,
      summaryText: `amp 1-click poll ${pollId} vote ${optionId} via ${channel} segment ${segmentId}`,
    });
  }
  return docs;
}

export class AmpForEmailFederationAdapter {
  private readonly poolFetcher?: FormbricksPoolFetcher;
  private readonly poolTimeoutMs: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitCooldownMs: number;
  private readonly readCacheTtlMs: number;
  private readonly nowMs: () => number;

  private readonly localIndex = new Map<string, IndexedPollDocument[]>();
  private readonly readCache = new Map<string, CacheEntry>();

  private circuitState: PoolCircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private circuitOpenedAtMs = 0;

  constructor(options: AmpForEmailAdapterOptions = {}) {
    this.poolFetcher = options.poolFetcher;
    this.poolTimeoutMs = Math.min(options.poolTimeoutMs ?? 250, F06_FALLBACK_BUDGET_MS - 50);
    this.circuitFailureThreshold = Math.max(1, options.circuitFailureThreshold ?? 2);
    this.circuitCooldownMs = Math.max(100, options.circuitCooldownMs ?? 15_000);
    this.readCacheTtlMs = Math.max(100, options.readCacheTtlMs ?? SES1_READ_CACHE_TTL_MS);
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  public getPoolCircuitState(): PoolCircuitState {
    if (this.circuitState === "OPEN" && this.nowMs() - this.circuitOpenedAtMs >= this.circuitCooldownMs) {
      this.circuitState = "HALF_OPEN";
    }
    return this.circuitState;
  }

  public ingestVotes(tenantId: string, votes: readonly AmpPollVoteEvent[]): number {
    if (votes.length === 0) {
      return 0;
    }
    let ingested = 0;
    for (const vote of votes) {
      const targetSources: readonly FederatedPollSourceName[] = ["amp_email_votes", "formbricks_responses"];
      for (const source of targetSources) {
        const key = this.indexKey(tenantId, vote.pollId, source);
        const existing =
          this.localIndex.get(key) ?? createSeedDocumentsForPoll(tenantId, vote.pollId, source);
        const docId = `vote_${vote.voteId}`;
        const filtered = existing.filter((d) => d.docId !== docId);
        filtered.push({
          docId,
          tenantId,
          pollId: vote.pollId,
          optionId: vote.optionId,
          campaignId: vote.campaignId,
          segmentId: vote.segmentId,
          channel: vote.channel,
          verifiedAmp: vote.verifiedAmp,
          locale: vote.locale,
          submittedAtMs: vote.submittedAtMs,
          baseScore: vote.relevanceScore,
          source,
          summaryText: `amp 1-click poll ${vote.pollId} option ${vote.optionId} ${vote.channel} ${vote.segmentId}`,
        });
        this.localIndex.set(key, filtered);
      }
      ingested += 1;
    }
    this.invalidateTenantCache(tenantId);
    return ingested;
  }

  public getSourceRowCounts(
    tenantId: string,
    pollId: string,
    sources: readonly FederatedPollSourceName[]
  ): Partial<Record<FederatedPollSourceName, number>> {
    const counts: Partial<Record<FederatedPollSourceName, number>> = {};
    for (const source of sources) {
      const docs = this.getLocalDocuments(tenantId, pollId, source);
      counts[source] = docs.length;
    }
    return counts;
  }

  public async fetchAndFilterSource(params: {
    readonly tenantId: string;
    readonly pollId: string;
    readonly queryText: string;
    readonly step: PlannedSourceStep;
  }): Promise<SourceFetchResult> {
    const cacheKey = this.buildReadCacheKey(params.tenantId, params.pollId, params.queryText, params.step);
    const cached = this.readCache.get(cacheKey);
    const now = this.nowMs();
    if (cached && cached.expiresAtMs > now) {
      return { ...cached.result, cacheHit: true };
    }

    const { docs, degradedFallback, fallbackReason } = await this.loadSourceDocuments(params);
    const evaluated = this.applyBitmapPrefilterAndRank({
      docs,
      queryText: params.queryText,
      step: params.step,
      degradedFallback,
      fallbackReason,
    });

    this.readCache.set(cacheKey, {
      expiresAtMs: this.nowMs() + this.readCacheTtlMs,
      result: evaluated,
    });

    return evaluated;
  }

  private async loadSourceDocuments(params: {
    readonly tenantId: string;
    readonly pollId: string;
    readonly queryText: string;
    readonly step: PlannedSourceStep;
  }): Promise<{
    readonly docs: readonly IndexedPollDocument[];
    readonly degradedFallback: boolean;
    readonly fallbackReason?: string;
  }> {
    const localDocs = this.getLocalDocuments(params.tenantId, params.pollId, params.step.source);
    if (!this.poolFetcher) {
      return { docs: localDocs, degradedFallback: false };
    }

    const state = this.getPoolCircuitState();
    if (state === "OPEN") {
      return {
        docs: localDocs,
        degradedFallback: true,
        fallbackReason: "SES2_CIRCUIT_OPEN_LOCAL_SNAPSHOT",
      };
    }

    try {
      const remoteDocs = await this.invokeWithTimeout(
        this.poolFetcher({
          tenantId: params.tenantId,
          pollId: params.pollId,
          source: params.step.source,
          queryText: params.queryText,
          pushedPredicates: params.step.pushedPredicates,
        }),
        this.poolTimeoutMs
      );
      const tenantSafeDocs = remoteDocs.filter((doc) => doc.tenantId === params.tenantId);
      this.recordPoolSuccess();
      return { docs: tenantSafeDocs, degradedFallback: false };
    } catch (err) {
      this.recordPoolFailure();
      const reason = err instanceof Error ? err.message : "POOL_FETCH_FAILED";
      return {
        docs: localDocs,
        degradedFallback: true,
        fallbackReason: `SES2_FALLBACK:${reason}`,
      };
    }
  }

  private applyBitmapPrefilterAndRank(params: {
    readonly docs: readonly IndexedPollDocument[];
    readonly queryText: string;
    readonly step: PlannedSourceStep;
    readonly degradedFallback: boolean;
    readonly fallbackReason?: string;
  }): SourceFetchResult {
    const { docs, step } = params;
    let candidateDocs: readonly IndexedPollDocument[] = docs;
    let bitmapBytes = 0;
    let prefilterMatchedCount = docs.length;

    if (docs.length > 0 && step.pushedPredicates.length > 0) {
      const bitsets = step.pushedPredicates.map((predicate) => buildPredicateBitset(docs, predicate));
      bitmapBytes = bitsets.reduce((acc, b) => acc + b.byteLength, 0);
      const intersected = intersectBitsets(bitsets);
      bitmapBytes += intersected.byteLength;
      prefilterMatchedCount = popcountBitset(intersected);
      const matchedIndices = extractSetBits(intersected);
      candidateDocs = matchedIndices.map((idx) => docs[idx]);
    }

    const filteredDocs =
      step.residualPredicates.length === 0
        ? candidateDocs
        : candidateDocs.filter((doc) =>
            step.residualPredicates.every((predicate) => matchesSinglePredicate(doc, predicate))
          );

    const rankedItems = rankDocuments(filteredDocs, params.queryText);
    const documentsById = new Map<string, IndexedPollDocument>();
    for (const doc of filteredDocs) {
      documentsById.set(doc.docId, doc);
    }

    return {
      source: step.source,
      items: rankedItems,
      documentsById,
      bitmapBytes,
      prefilterMatchedCount,
      cacheHit: false,
      degradedFallback: params.degradedFallback,
      fallbackReason: params.fallbackReason,
    };
  }

  private invokeWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`POOL_TIMEOUT_AFTER_${timeoutMs}MS`));
      }, timeoutMs);

      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error("POOL_ERROR"));
        }
      );
    });
  }

  private recordPoolSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitState = "CLOSED";
  }

  private recordPoolFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.circuitFailureThreshold) {
      this.circuitState = "OPEN";
      this.circuitOpenedAtMs = this.nowMs();
    }
  }

  private getLocalDocuments(
    tenantId: string,
    pollId: string,
    source: FederatedPollSourceName
  ): IndexedPollDocument[] {
    const key = this.indexKey(tenantId, pollId, source);
    const existing = this.localIndex.get(key);
    if (existing) {
      return existing;
    }
    const seeded = createSeedDocumentsForPoll(tenantId, pollId, source);
    this.localIndex.set(key, seeded);
    return seeded;
  }

  private indexKey(tenantId: string, pollId: string, source: FederatedPollSourceName): string {
    return `${tenantId}::${pollId}::${source}`;
  }

  private buildReadCacheKey(
    tenantId: string,
    pollId: string,
    queryText: string,
    step: PlannedSourceStep
  ): string {
    const digest = sha256Hex(
      canonicalJsonStringify({
        pollId,
        queryText,
        source: step.source,
        pushed: step.pushedPredicates,
        residual: step.residualPredicates,
      })
    );
    return `${tenantId}:${digest}`;
  }

  private invalidateTenantCache(tenantId: string): void {
    const prefix = `${tenantId}:`;
    for (const key of this.readCache.keys()) {
      if (key.startsWith(prefix)) {
        this.readCache.delete(key);
      }
    }
  }
}
