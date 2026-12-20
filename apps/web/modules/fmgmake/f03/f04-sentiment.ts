export interface SentimentResponseRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly themeKey: string;
  readonly score: number;
  readonly responseText?: string;
}

export interface SentimentClusterRecord {
  readonly tenantId: string;
  readonly themeKey: string;
  readonly polarity: "positive" | "neutral" | "negative";
  readonly responseCount: number;
  readonly avgScore: number;
}

export interface SentimentRepository {
  addResponse(record: SentimentResponseRecord): Promise<void>;
  listResponsesByTenant(tenantId: string): Promise<readonly SentimentResponseRecord[]>;
  deleteResponsesByTheme(tenantId: string, themeKey: string): Promise<number>;
  upsertCluster(cluster: SentimentClusterRecord): Promise<SentimentClusterRecord>;
  deleteCluster(tenantId: string, themeKey: string): Promise<boolean>;
  listClusters(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<readonly SentimentClusterRecord[]>;
  listClustersPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly SentimentClusterRecord[]; nextCursor: string | null }>;
  getCluster(tenantId: string, themeKey: string): Promise<SentimentClusterRecord | null>;
  renameTheme(tenantId: string, fromThemeKey: string, toThemeKey: string): Promise<number>;
}

const POSITIVE_WORDS = new Set<string>([
  "great",
  "love",
  "excellent",
  "fast",
  "helpful",
  "smooth",
  "intuitive",
  "reliable",
  "amazing",
  "easy",
  "clear",
  "responsive",
]);

const NEGATIVE_WORDS = new Set<string>([
  "bad",
  "terrible",
  "slow",
  "broken",
  "confusing",
  "frustrating",
  "buggy",
  "crash",
  "poor",
  "awful",
  "hate",
  "difficult",
  "unusable",
  "laggy",
]);

const NEGATION_WORDS = new Set<string>([
  "not",
  "never",
  "no",
  "hardly",
  "barely",
  "cannot",
  "cant",
  "didnt",
  "doesnt",
  "isnt",
  "wasnt",
]);

const INTENSIFIER_WORDS = new Set<string>(["very", "extremely", "really", "super", "totally", "completely"]);

function tokenSentiment(token: string): number {
  if (POSITIVE_WORDS.has(token)) return 1;
  if (NEGATIVE_WORDS.has(token)) return -1;
  return 0;
}

export function scoreResponseText(text: string): number {
  const tokens = text
    .toLowerCase()
    .replaceAll("'", "")
    .split(/[^a-z]+/)
    .filter((token) => token.length > 0);

  let total = 0;
  let matched = 0;
  let negated = false;
  let multiplier = 1;

  for (const token of tokens) {
    if (NEGATION_WORDS.has(token)) {
      negated = true;
      continue;
    }
    if (INTENSIFIER_WORDS.has(token)) {
      multiplier = 1.5;
      continue;
    }
    const base = tokenSentiment(token);
    if (base === 0) {
      continue;
    }
    total += base * multiplier * (negated ? -1 : 1);
    matched += 1;
    negated = false;
    multiplier = 1;
  }

  if (matched === 0) {
    return 0;
  }
  const clamped = Math.max(-1, Math.min(1, total / matched));
  return Number(clamped.toFixed(4));
}

function classifyPolarity(avgScore: number): SentimentClusterRecord["polarity"] {
  if (avgScore >= 0.2) return "positive";
  if (avgScore <= -0.2) return "negative";
  return "neutral";
}

/**
 * R22-F04 (PR #45 Production Upgrade):
 * Fixes PR #45 cluster-resurrection bug by purging underlying responses when deleting a cluster,
 * and measures server-side latency instead of trusting client-supplied `observedLatencyMs`.
 */
export class ProductionSentimentService {
  constructor(private readonly repo: SentimentRepository) {}

  async ingestAndRecompute(record: {
    id: string;
    tenantId: string;
    themeKey: string;
    score?: number;
    responseText?: string;
  }): Promise<{
    clusters: readonly SentimentClusterRecord[];
    serverLatencyMs: number;
    computedScore: number;
  }> {
    const started = performance.now();
    const responseText = record.responseText;
    let computedScore: number;
    let normalized: SentimentResponseRecord;
    if (typeof responseText === "string" && responseText.trim().length > 0) {
      computedScore = scoreResponseText(responseText);
      normalized = {
        id: record.id,
        tenantId: record.tenantId,
        themeKey: record.themeKey,
        score: computedScore,
        responseText,
      };
    } else {
      computedScore = record.score ?? 0;
      normalized = {
        id: record.id,
        tenantId: record.tenantId,
        themeKey: record.themeKey,
        score: computedScore,
      };
    }

    await this.repo.addResponse(normalized);
    const clusters = await this.recomputeClusters(record.tenantId);
    const serverLatencyMs = Math.max(0, Math.round(performance.now() - started));
    return { clusters, serverLatencyMs, computedScore };
  }

  async recomputeClusters(tenantId: string): Promise<readonly SentimentClusterRecord[]> {
    const responses = await this.repo.listResponsesByTenant(tenantId);
    const grouped = new Map<string, number[]>();
    for (const r of responses) {
      const list = grouped.get(r.themeKey) ?? [];
      list.push(r.score);
      grouped.set(r.themeKey, list);
    }

    const results: SentimentClusterRecord[] = [];
    for (const [themeKey, scores] of grouped.entries()) {
      const avgScore = scores.reduce((a, b) => a + b, 0) / scores.length;
      const saved = await this.repo.upsertCluster({
        tenantId,
        themeKey,
        polarity: classifyPolarity(avgScore),
        responseCount: scores.length,
        avgScore: Number(avgScore.toFixed(4)),
      });
      results.push(saved);
    }
    return results;
  }

  async listClustersPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly SentimentClusterRecord[]; nextCursor: string | null }> {
    return this.repo.listClustersPaginated(tenantId, opts);
  }

  async getCluster(tenantId: string, themeKey: string): Promise<SentimentClusterRecord | null> {
    return this.repo.getCluster(tenantId, themeKey);
  }

  async renameCluster(
    tenantId: string,
    fromThemeKey: string,
    toThemeKey: string
  ): Promise<{ renamedCount: number; clusters: readonly SentimentClusterRecord[] }> {
    const renamedCount = await this.repo.renameTheme(tenantId, fromThemeKey, toThemeKey);
    if (fromThemeKey !== toThemeKey) {
      await this.repo.deleteCluster(tenantId, fromThemeKey);
    }
    const clusters = await this.recomputeClusters(tenantId);
    return { renamedCount, clusters };
  }

  async deleteClusterAndResponses(tenantId: string, themeKey: string): Promise<boolean> {
    await this.repo.deleteResponsesByTheme(tenantId, themeKey);
    return this.repo.deleteCluster(tenantId, themeKey);
  }
}
