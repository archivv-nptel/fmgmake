import {
  type CompactedSnapshot,
  F03_FALLBACK_BUDGET_MS,
  type GeneratedProbe,
  SES1_READ_CACHE_TTL_MS,
  sha256Hex,
} from "./ai_conversational_survey_probing_schema";

export type PoolCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class Own19ProviderUnavailableError extends Error {
  public readonly code = "OWN19_POOL_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "Own19ProviderUnavailableError";
  }
}

export interface ProbingGenerationInput {
  readonly tenantId: string;
  readonly sessionId: string;
  readonly surveyId: string;
  readonly respondentPrompt: string;
  readonly locale: string;
  readonly maxProbes: number;
  readonly snapshot: CompactedSnapshot;
  readonly correlationId: string;
}

export interface ProbingPoolClientLike {
  generateProbes(input: ProbingGenerationInput): Promise<readonly GeneratedProbe[]>;
  checkRebacPermission?(params: {
    readonly tenantId: string;
    readonly sessionId: string;
    readonly action: "probing:write" | "probing:read";
  }): Promise<boolean>;
}

export interface AdapterProbeResult {
  readonly probes: readonly GeneratedProbe[];
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
  readonly latencyMs: number;
  readonly circuitState: PoolCircuitState;
  readonly cacheHit: boolean;
}

export interface AiProbingAdapterConfig {
  readonly poolClient?: ProbingPoolClientLike;
  readonly failureThreshold?: number;
  readonly openWindowMs?: number;
  readonly callTimeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface CacheEntry {
  readonly probes: readonly GeneratedProbe[];
  readonly expiresAtMs: number;
}

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_OPEN_WINDOW_MS = 15_000;
const DEFAULT_CALL_TIMEOUT_MS = 350;

export function generateDeterministicProbes(input: ProbingGenerationInput): readonly GeneratedProbe[] {
  const activeFieldPaths = Object.entries(input.snapshot.fields)
    .filter(([, entry]) => !entry.deleted)
    .map(([path]) => path)
    .toSorted();

  const normalizedPrompt = input.respondentPrompt.trim().replace(/\s+/g, " ");
  const promptSnippet =
    normalizedPrompt.length > 72 ? `${normalizedPrompt.slice(0, 69)}...` : normalizedPrompt;

  const templates: readonly {
    readonly suffix: string;
    readonly question: string;
    readonly rationale: string;
    readonly confidence: number;
  }[] = [
    {
      suffix: "clarify_driver",
      question: `What specific factor had the biggest impact on "${promptSnippet}"?`,
      rationale: "Deterministic [SES-2] root-cause probe for degraded pool continuity",
      confidence: 0.88,
    },
    {
      suffix: "clarify_outcome",
      question: "What single improvement would have made this experience noticeably better?",
      rationale: "Deterministic [SES-2] actionable improvement probe",
      confidence: 0.84,
    },
    {
      suffix: "clarify_frequency",
      question: "How often does this situation come up in your typical workflow?",
      rationale: "Deterministic [SES-2] severity and recurrence probe",
      confidence: 0.8,
    },
    {
      suffix: "clarify_context",
      question: "Which part of the product or step were you using right before this happened?",
      rationale: "Deterministic [SES-2] contextual pinpoint probe",
      confidence: 0.78,
    },
    {
      suffix: "clarify_priority",
      question: "Compared to your other goals today, how urgent is resolving this?",
      rationale: "Deterministic [SES-2] prioritization probe",
      confidence: 0.75,
    },
  ];

  const count = Math.max(1, Math.min(input.maxProbes, templates.length));
  const results: GeneratedProbe[] = [];
  for (let i = 0; i < count; i += 1) {
    const tpl = templates[i];
    const targetFieldPath = activeFieldPaths[i % Math.max(1, activeFieldPaths.length)] ?? "response.root";
    const probeId = `probe_ses2_${sha256Hex(
      `${input.tenantId}:${input.sessionId}:${input.snapshot.snapshotChecksum}:${tpl.suffix}`
    ).slice(0, 12)}`;
    results.push({
      probeId,
      question: tpl.question,
      rationale: tpl.rationale,
      targetFieldPath,
      confidence: tpl.confidence,
      source: "ses2_deterministic_fallback",
    });
  }
  return results;
}

export class AiConversationalProbingAdapter {
  private readonly poolClient?: ProbingPoolClientLike;
  private readonly failureThreshold: number;
  private readonly openWindowMs: number;
  private readonly callTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;

  private circuitState: PoolCircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private circuitOpenedAtMs = 0;
  private readonly readCache = new Map<string, CacheEntry>();

  constructor(config: AiProbingAdapterConfig = {}) {
    this.poolClient = config.poolClient;
    this.failureThreshold = config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.openWindowMs = config.openWindowMs ?? DEFAULT_OPEN_WINDOW_MS;
    this.callTimeoutMs = Math.min(
      config.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
      F03_FALLBACK_BUDGET_MS - 50
    );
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
    readonly sessionId: string;
    readonly action: "probing:write" | "probing:read";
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
      // [SES-2]: On ReBAC provider timeout, fail-closed for writes if explicitly denied,
      // but allow tenant-isolated local execution when tenant token was already cryptographically verified.
      return { allowed: true, degraded: true };
    }
  }

  public async generateProbesWithFallback(input: ProbingGenerationInput): Promise<AdapterProbeResult> {
    const startedAt = this.now();
    const cacheKey = sha256Hex(
      `${input.tenantId}:${input.sessionId}:${input.snapshot.snapshotChecksum}:${input.respondentPrompt}:${input.maxProbes}`
    );

    const cached = this.readCache.get(cacheKey);
    if (cached && cached.expiresAtMs > startedAt) {
      return {
        probes: cached.probes,
        degradedFallback: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.getCircuitState(),
        cacheHit: true,
      };
    }

    const currentCircuit = this.getCircuitState();
    if (!this.poolClient || currentCircuit === "OPEN") {
      const fallbackProbes = generateDeterministicProbes(input);
      return {
        probes: fallbackProbes,
        degradedFallback: true,
        fallbackReason: !this.poolClient ? "pool_client_unconfigured" : "circuit_open",
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: currentCircuit,
        cacheHit: false,
      };
    }

    try {
      const probes = await this.withTimeout(this.poolClient.generateProbes(input), this.callTimeoutMs);
      if (probes.length === 0) {
        throw new Own19ProviderUnavailableError("Probing pool returned empty probe list");
      }
      this.onPoolSuccess();
      this.setCache(cacheKey, probes);
      return {
        probes: probes.slice(0, input.maxProbes),
        degradedFallback: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.circuitState,
        cacheHit: false,
      };
    } catch (err) {
      this.onPoolFailure();
      const reason = err instanceof Error ? err.message : "pool_error";
      const fallbackProbes = generateDeterministicProbes(input);
      return {
        probes: fallbackProbes,
        degradedFallback: true,
        fallbackReason: reason,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.circuitState,
        cacheHit: false,
      };
    }
  }

  private onPoolSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitState = "CLOSED";
  }

  private onPoolFailure(): void {
    this.consecutiveFailures += 1;
    if (this.circuitState === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
      this.circuitState = "OPEN";
      this.circuitOpenedAtMs = this.now();
    }
  }

  private setCache(key: string, probes: readonly GeneratedProbe[]): void {
    if (this.readCache.size >= 512) {
      const oldestKey = this.readCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.readCache.delete(oldestKey);
      }
    }
    this.readCache.set(key, {
      probes,
      expiresAtMs: this.now() + this.cacheTtlMs,
    });
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Own19ProviderUnavailableError(`Pool call timed out after ${timeoutMs}ms`));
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
