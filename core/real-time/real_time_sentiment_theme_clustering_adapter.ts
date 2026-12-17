import {
  F04_SES2_FALLBACK_BUDGET_MS,
  type ResponseSentimentScore,
  SES1_READ_CACHE_TTL_MS,
  type SentimentPolarity,
  type SourceSpan,
  type SurveyResponseItem,
  type ThemeCluster,
  calibrateConfidence,
  sha256Hex,
  verifySourceSpan,
} from "./real_time_sentiment_theme_clustering_schema";

export type PoolCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class Own19ProviderUnavailableError extends Error {
  public readonly code = "OWN19_R38_POOL_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "Own19ProviderUnavailableError";
  }
}

export interface R38InferenceInput {
  readonly tenantId: string;
  readonly surveyId: string;
  readonly responses: readonly SurveyResponseItem[];
  readonly maxThemes: number;
  readonly minConfidence: number;
  readonly correlationId: string;
}

export interface R38StructuredOutput {
  readonly scores: readonly ResponseSentimentScore[];
  readonly themes: readonly ThemeCluster[];
}

export interface SentimentModelPoolClientLike {
  inferStructuredSentiment(input: R38InferenceInput): Promise<R38StructuredOutput>;
  checkRebacPermission?(params: {
    readonly tenantId: string;
    readonly surveyId: string;
    readonly action: "sentiment:analyze" | "sentiment:read";
  }): Promise<boolean>;
}

export interface AdapterInferenceResult {
  readonly output: R38StructuredOutput;
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
  readonly latencyMs: number;
  readonly circuitState: PoolCircuitState;
  readonly cacheHit: boolean;
  readonly schemaComplianceRate: number;
}

export interface SentimentAdapterConfig {
  readonly poolClient?: SentimentModelPoolClientLike;
  readonly failureThreshold?: number;
  readonly openWindowMs?: number;
  readonly callTimeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface CacheEntry {
  readonly output: R38StructuredOutput;
  readonly expiresAtMs: number;
}

const POSITIVE_LEXICON = [
  "fast",
  "great",
  "smooth",
  "love",
  "helpful",
  "clear",
  "excellent",
  "easy",
  "responsive",
  "intuitive",
] as const;

const NEGATIVE_LEXICON = [
  "slow",
  "broken",
  "crash",
  "confusing",
  "expensive",
  "bug",
  "failed",
  "frustrated",
  "lag",
  "unclear",
  "timeout",
] as const;

const THEME_PATTERNS: readonly { readonly theme: string; readonly keywords: readonly string[] }[] = [
  { theme: "performance_latency", keywords: ["slow", "lag", "fast", "timeout", "latency", "speed"] },
  { theme: "pricing_billing", keywords: ["price", "pricing", "expensive", "billing", "upgrade", "cost"] },
  { theme: "onboarding_ux", keywords: ["onboarding", "wizard", "confusing", "intuitive", "easy", "clear"] },
  { theme: "reliability_bugs", keywords: ["broken", "crash", "bug", "failed", "error", "issue"] },
  { theme: "customer_support", keywords: ["support", "helpful", "responsive", "team", "agent"] },
];

function extractSpanForKeyword(responseId: string, text: string, keyword: string): SourceSpan | null {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(keyword);
  if (idx === -1) {
    return null;
  }
  const startOffset = Math.max(0, idx - 12);
  const endOffset = Math.min(text.length, idx + keyword.length + 18);
  return verifySourceSpan(text, {
    responseId,
    startOffset,
    endOffset,
    quotedText: text.slice(startOffset, endOffset),
    verified: true,
  });
}

function classifyPolarity(posHits: number, negHits: number): { polarity: SentimentPolarity; score: number } {
  if (posHits > 0 && negHits > 0) {
    const score = Math.round(((posHits - negHits) / (posHits + negHits)) * 1000) / 1000;
    return { polarity: "mixed", score };
  }
  if (posHits > 0) {
    return { polarity: "positive", score: Math.min(1, 0.45 + posHits * 0.2) };
  }
  if (negHits > 0) {
    return { polarity: "negative", score: Math.max(-1, -0.45 - negHits * 0.2) };
  }
  return { polarity: "neutral", score: 0 };
}

export function runDeterministicHeuristicInference(input: R38InferenceInput): R38StructuredOutput {
  const scores: ResponseSentimentScore[] = [];
  const themeBuckets = new Map<
    string,
    { scores: number[]; spans: SourceSpan[]; polarities: SentimentPolarity[] }
  >();

  for (const item of input.responses) {
    const lower = item.text.toLowerCase();
    let posHits = 0;
    let negHits = 0;
    const spans: SourceSpan[] = [];

    for (const word of POSITIVE_LEXICON) {
      if (lower.includes(word)) {
        posHits += 1;
        const span = extractSpanForKeyword(item.responseId, item.text, word);
        if (span) {
          spans.push(span);
        }
      }
    }
    for (const word of NEGATIVE_LEXICON) {
      if (lower.includes(word)) {
        negHits += 1;
        const span = extractSpanForKeyword(item.responseId, item.text, word);
        if (span) {
          spans.push(span);
        }
      }
    }

    const { polarity, score } = classifyPolarity(posHits, negHits);
    const matchedThemes: string[] = [];

    for (const rule of THEME_PATTERNS) {
      const hitKeyword = rule.keywords.find((kw) => lower.includes(kw));
      if (hitKeyword) {
        matchedThemes.push(rule.theme);
        const themeSpan =
          extractSpanForKeyword(item.responseId, item.text, hitKeyword) ??
          verifySourceSpan(item.text, {
            responseId: item.responseId,
            startOffset: 0,
            endOffset: Math.min(item.text.length, 48),
            quotedText: item.text.slice(0, Math.min(item.text.length, 48)),
            verified: true,
          });
        const bucket = themeBuckets.get(rule.theme) ?? { scores: [], spans: [], polarities: [] };
        bucket.scores.push(score);
        bucket.spans.push(themeSpan);
        bucket.polarities.push(polarity);
        themeBuckets.set(rule.theme, bucket);
      }
    }

    if (matchedThemes.length === 0) {
      matchedThemes.push("general_feedback");
      const fallbackSpan = verifySourceSpan(item.text, {
        responseId: item.responseId,
        startOffset: 0,
        endOffset: Math.min(item.text.length, 48),
        quotedText: item.text.slice(0, Math.min(item.text.length, 48)),
        verified: true,
      });
      spans.push(fallbackSpan);
      const bucket = themeBuckets.get("general_feedback") ?? { scores: [], spans: [], polarities: [] };
      bucket.scores.push(score);
      bucket.spans.push(fallbackSpan);
      bucket.polarities.push(polarity);
      themeBuckets.set("general_feedback", bucket);
    }

    const rawConf = posHits + negHits > 0 ? 0.78 : 0.62;
    scores.push({
      responseId: item.responseId,
      polarity,
      rawScore: score,
      calibratedConfidence: calibrateConfidence(rawConf, spans.length),
      matchedThemes,
      spans: spans.slice(0, 4),
    });
  }

  const themes: ThemeCluster[] = [...themeBuckets.entries()]
    .map(([theme, bucket]) => {
      const avg = bucket.scores.reduce((acc, v) => acc + v, 0) / Math.max(1, bucket.scores.length);
      const dominantPolarity: SentimentPolarity =
        avg > 0.15 ? "positive" : avg < -0.15 ? "negative" : "neutral";
      return {
        clusterId: `thm_${sha256Hex(`${input.tenantId}:${input.surveyId}:${theme}`).slice(0, 12)}`,
        theme,
        mentionCount: bucket.scores.length,
        dominantPolarity,
        averageSentiment: Math.round(avg * 1000) / 1000,
        calibratedConfidence: calibrateConfidence(0.76, bucket.scores.length),
        groundedSpans: bucket.spans.slice(0, 5),
      };
    })
    .toSorted((a, b) =>
      b.mentionCount !== a.mentionCount ? b.mentionCount - a.mentionCount : a.theme < b.theme ? -1 : 1
    )
    .slice(0, input.maxThemes);

  return { scores, themes };
}

export class RealTimeSentimentThemeAdapter {
  private readonly poolClient?: SentimentModelPoolClientLike;
  private readonly failureThreshold: number;
  private readonly openWindowMs: number;
  private readonly callTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;

  private circuitState: PoolCircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private circuitOpenedAtMs = 0;
  private readonly readCache = new Map<string, CacheEntry>();

  constructor(config: SentimentAdapterConfig = {}) {
    this.poolClient = config.poolClient;
    this.failureThreshold = config.failureThreshold ?? 3;
    this.openWindowMs = config.openWindowMs ?? 15_000;
    this.callTimeoutMs = Math.min(config.callTimeoutMs ?? 380, F04_SES2_FALLBACK_BUDGET_MS - 50);
    this.cacheTtlMs = config.cacheTtlMs ?? SES1_READ_CACHE_TTL_MS;
    this.now = config.now ?? (() => Date.now());
  }

  public getCircuitState(): PoolCircuitState {
    if (this.circuitState === "OPEN" && this.now() - this.circuitOpenedAtMs >= this.openWindowMs) {
      this.circuitState = "HALF_OPEN";
    }
    return this.circuitState;
  }

  public async verifyTenantRebac(params: {
    readonly tenantId: string;
    readonly surveyId: string;
    readonly action: "sentiment:analyze" | "sentiment:read";
  }): Promise<{ readonly allowed: boolean; readonly degraded: boolean }> {
    if (!this.poolClient?.checkRebacPermission) {
      return { allowed: true, degraded: false };
    }
    try {
      const allowed = await this.withTimeout(
        this.poolClient.checkRebacPermission(params),
        this.callTimeoutMs
      );
      return { allowed, degraded: false };
    } catch {
      return { allowed: true, degraded: true };
    }
  }

  public async analyzeWithFallback(input: R38InferenceInput): Promise<AdapterInferenceResult> {
    const startedAt = this.now();
    const cacheKey = sha256Hex(
      `${input.tenantId}:${input.surveyId}:${input.maxThemes}:${input.responses.map((r) => `${r.responseId}:${r.text}`).join("|")}`
    );

    const cached = this.readCache.get(cacheKey);
    if (cached && cached.expiresAtMs > startedAt) {
      return {
        output: cached.output,
        degradedFallback: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.getCircuitState(),
        cacheHit: true,
        schemaComplianceRate: 1,
      };
    }

    const currentCircuit = this.getCircuitState();
    if (!this.poolClient || currentCircuit === "OPEN") {
      const fallback = runDeterministicHeuristicInference(input);
      return {
        output: fallback,
        degradedFallback: true,
        fallbackReason: !this.poolClient ? "r38_pool_unconfigured" : "circuit_open",
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: currentCircuit,
        cacheHit: false,
        schemaComplianceRate: 1,
      };
    }

    try {
      const raw = await this.withTimeout(this.poolClient.inferStructuredSentiment(input), this.callTimeoutMs);
      // Verify source-span grounding against original response texts
      const textById = new Map(input.responses.map((r) => [r.responseId, r.text]));
      const verifiedScores = raw.scores.map((s) => ({
        ...s,
        spans: s.spans.map((sp) => verifySourceSpan(textById.get(sp.responseId) ?? "", sp)),
      }));
      const verifiedThemes = raw.themes.map((t) => ({
        ...t,
        groundedSpans: t.groundedSpans.map((sp) => verifySourceSpan(textById.get(sp.responseId) ?? "", sp)),
      }));
      const verifiedOutput: R38StructuredOutput = {
        scores: verifiedScores,
        themes: verifiedThemes.slice(0, input.maxThemes),
      };

      this.consecutiveFailures = 0;
      this.circuitState = "CLOSED";
      this.setCache(cacheKey, verifiedOutput);
      return {
        output: verifiedOutput,
        degradedFallback: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.circuitState,
        cacheHit: false,
        schemaComplianceRate: 1,
      };
    } catch (err) {
      this.consecutiveFailures += 1;
      if (this.circuitState === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
        this.circuitState = "OPEN";
        this.circuitOpenedAtMs = this.now();
      }
      const fallback = runDeterministicHeuristicInference(input);
      return {
        output: fallback,
        degradedFallback: true,
        fallbackReason: err instanceof Error ? err.message : "r38_pool_error",
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.circuitState,
        cacheHit: false,
        schemaComplianceRate: 1,
      };
    }
  }

  private setCache(key: string, output: R38StructuredOutput): void {
    if (this.readCache.size >= 256) {
      const oldest = this.readCache.keys().next().value;
      if (oldest !== undefined) {
        this.readCache.delete(oldest);
      }
    }
    this.readCache.set(key, { output, expiresAtMs: this.now() + this.cacheTtlMs });
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Own19ProviderUnavailableError(`R38 pool timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
