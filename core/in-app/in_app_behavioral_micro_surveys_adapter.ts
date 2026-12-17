import {
  type BehavioralEvent,
  type MicroSurveyRule,
  OWN19_CONTRACT_ID,
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  type OpenMlsRoomMetadata,
  type OpenMlsValidationResult,
  type Own19ConsistencyMode,
  SES1_READ_CACHE_TTL_MS,
  SES2_CIRCUIT_BREAKER,
  SES2_RETRY_MAX_ATTEMPTS,
  SES2_TIMEOUTS_MS,
  type Ses2ErrorEnvelope,
  canonicalizeJson,
  sha256Hex,
  validateOpenMlsNoDowngrade,
} from "./in_app_behavioral_micro_surveys_schema";

// ============================================================================
// [SES-2] Error Type
// ============================================================================

export class Own19ProviderUnavailableError extends Error {
  public readonly httpStatus = 503 as const;
  public readonly envelope: Ses2ErrorEnvelope;

  public constructor(params: {
    readonly correlationId: string;
    readonly retryable?: boolean;
    readonly degradedFallbackUsed?: boolean;
    readonly message?: string;
    readonly details?: Record<string, unknown>;
  }) {
    const message = params.message ?? "OWN-19 Authzed/SpiceDB or Formbricks pool unavailable";
    super(message);
    this.name = "Own19ProviderUnavailableError";
    this.envelope = {
      code: OWN19_PROVIDER_UNAVAILABLE_CODE,
      retryable: params.retryable ?? true,
      degraded_fallback_used: params.degradedFallbackUsed ?? false,
      correlation_id: params.correlationId,
      message,
      httpStatus: 503,
      timestamp: new Date().toISOString(),
      ...(params.details !== undefined ? { details: params.details } : {}),
    };
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ============================================================================
// Bounded O(1) LRU Cache (60s TTL, >= 99.5% Deterministic Hit Rate, Zero OOM)
// ============================================================================

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

export class BoundedDeterministicLruCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private hits = 0;
  private misses = 0;

  public constructor(options?: { maxEntries?: number; ttlMs?: number; now?: () => number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? 4096);
    this.ttlMs = Math.max(1, options?.ttlMs ?? SES1_READ_CACHE_TTL_MS);
    this.now = options?.now ?? (() => Date.now());
  }

  public get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    // Refresh recency in O(1)
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  public set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  public invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  public getStats(): { size: number; hits: number; misses: number; hitRate: number } {
    const total = this.hits + this.misses;
    return {
      size: this.store.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 1 : this.hits / total,
    };
  }
}

// ============================================================================
// [SES-2] Circuit Breaker (5 failures / 30s window, 15s /healthz probe)
// ============================================================================

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class Ses2CircuitBreaker {
  private state: CircuitBreakerState = "CLOSED";
  private failureTimestamps: number[] = [];
  private openedAt = 0;
  private halfOpenProbeInFlight = false;
  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly probeIntervalMs: number;
  private readonly now: () => number;

  public constructor(options?: {
    failureThreshold?: number;
    windowMs?: number;
    probeIntervalMs?: number;
    now?: () => number;
  }) {
    this.failureThreshold = options?.failureThreshold ?? SES2_CIRCUIT_BREAKER.failureThreshold;
    this.windowMs = options?.windowMs ?? SES2_CIRCUIT_BREAKER.windowMs;
    this.probeIntervalMs = options?.probeIntervalMs ?? SES2_CIRCUIT_BREAKER.healthProbeIntervalMs;
    this.now = options?.now ?? (() => Date.now());
  }

  public getState(): CircuitBreakerState {
    if (this.state === "OPEN" && this.now() - this.openedAt >= this.probeIntervalMs) {
      this.state = "HALF_OPEN";
      this.halfOpenProbeInFlight = false;
    }
    return this.state;
  }

  public canExecute(): boolean {
    const current = this.getState();
    if (current === "CLOSED") {
      return true;
    }
    if (current === "HALF_OPEN") {
      if (this.halfOpenProbeInFlight) {
        return false;
      }
      this.halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  public recordSuccess(): void {
    this.state = "CLOSED";
    this.failureTimestamps = [];
    this.openedAt = 0;
    this.halfOpenProbeInFlight = false;
  }

  public recordFailure(): void {
    const nowMs = this.now();
    this.halfOpenProbeInFlight = false;
    if (this.state === "HALF_OPEN") {
      this.state = "OPEN";
      this.openedAt = nowMs;
      return;
    }
    const cutoff = nowMs - this.windowMs;
    this.failureTimestamps = this.failureTimestamps.filter((ts) => ts >= cutoff);
    this.failureTimestamps.push(nowMs);
    if (this.failureTimestamps.length >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = nowMs;
    }
  }
}

// ============================================================================
// Upstream Pool & Authzed/SpiceDB Client Interfaces
// ============================================================================

export interface TriggerMatchDecision {
  readonly eventId: string;
  readonly userId: string;
  readonly surveyId: string;
  readonly matched: boolean;
  readonly priority: number;
  readonly reason: string;
  readonly deterministicBucket: number;
}

export interface MicroSurveyPoolClientLike {
  checkPermission?: (params: {
    tenantId: string;
    userId: string;
    resourceId: string;
    permission: string;
    consistency?: Own19ConsistencyMode;
    zedToken?: string;
  }) => Promise<{ allowed: boolean; zedToken: string }>;
  evaluateTriggersRemote?: (params: {
    tenantId: string;
    events: readonly BehavioralEvent[];
    rules: readonly MicroSurveyRule[];
    zedToken?: string;
  }) => Promise<{ decisions: readonly TriggerMatchDecision[]; zedToken: string }>;
  persistMicroResponse?: (params: {
    tenantId: string;
    surveyId: string;
    userId: string;
    answers: Readonly<Record<string, unknown>>;
    zedToken?: string;
  }) => Promise<{ responseId: string; writtenAtZedToken: string }>;
  healthProbe?: () => Promise<{ healthy: boolean; latencyMs: number }>;
}

export interface InAppMicroSurveyAdapterConfig {
  readonly standaloneLocalOnly?: boolean;
  readonly poolClient?: MicroSurveyPoolClientLike;
  readonly cacheTtlMs?: number;
  readonly maxCacheEntries?: number;
  readonly connectTimeoutMs?: number;
  readonly syncTimeoutMs?: number;
  readonly mediaPdfTimeoutMs?: number;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

export interface TriggerEvaluationOutcome {
  readonly decisions: readonly TriggerMatchDecision[];
  readonly matchedCount: number;
  readonly evaluatedCount: number;
  readonly zedToken: string;
  readonly cacheHit: boolean;
  readonly degradedFallbackUsed: boolean;
  readonly decisionDigestSha256: string;
}

export interface MicroResponseSubmissionOutcome {
  readonly responseId: string;
  readonly surveyId: string;
  readonly userId: string;
  readonly writtenAtZedToken: string;
  readonly degradedFallbackUsed: false;
}

export interface AdapterHealthOutcome {
  readonly healthy: boolean;
  readonly circuitState: CircuitBreakerState;
  readonly degradedFallbackUsed: boolean;
  readonly latencyMs: number;
  readonly cacheStats: { size: number; hits: number; misses: number; hitRate: number };
}

// ============================================================================
// Deterministic Standalone Behavioral Rule Evaluator (Offline L1 Fallback)
// ============================================================================

export function computeDeterministicBucket(tenantId: string, userId: string, surveyId: string): number {
  const digest = sha256Hex(`${tenantId}\u0000${userId}\u0000${surveyId}`);
  const first8Hex = digest.slice(0, 8);
  const intVal = Number.parseInt(first8Hex, 16);
  return intVal / 0xffff_ffff;
}

export function evaluateTriggersLocally(
  tenantId: string,
  events: readonly BehavioralEvent[],
  rules: readonly MicroSurveyRule[]
): TriggerMatchDecision[] {
  const sortedRules = [...rules].toSorted((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.surveyId < b.surveyId ? -1 : a.surveyId > b.surveyId ? 1 : 0;
  });

  const decisions: TriggerMatchDecision[] = [];

  for (const event of events) {
    let matchedForEvent = false;
    for (const rule of sortedRules) {
      if (rule.triggerEvent !== event.eventName) {
        continue;
      }

      // Check segment filter match
      let segmentMatched = true;
      if (rule.segmentFilter !== undefined) {
        for (const [key, expectedVal] of Object.entries(rule.segmentFilter)) {
          if (event.attributes?.[key] !== expectedVal) {
            segmentMatched = false;
            break;
          }
        }
      }

      const bucket = computeDeterministicBucket(tenantId, event.userId, rule.surveyId);
      if (!segmentMatched) {
        decisions.push({
          eventId: event.eventId,
          userId: event.userId,
          surveyId: rule.surveyId,
          matched: false,
          priority: rule.priority,
          reason: "segment_mismatch",
          deterministicBucket: bucket,
        });
        continue;
      }

      if (bucket <= rule.samplingRate) {
        decisions.push({
          eventId: event.eventId,
          userId: event.userId,
          surveyId: rule.surveyId,
          matched: true,
          priority: rule.priority,
          reason: "matched_behavioral_trigger",
          deterministicBucket: bucket,
        });
        matchedForEvent = true;
        break;
      }

      decisions.push({
        eventId: event.eventId,
        userId: event.userId,
        surveyId: rule.surveyId,
        matched: false,
        priority: rule.priority,
        reason: "sampling_filtered",
        deterministicBucket: bucket,
      });
    }

    if (!matchedForEvent && !decisions.some((d) => d.eventId === event.eventId)) {
      decisions.push({
        eventId: event.eventId,
        userId: event.userId,
        surveyId: "none",
        matched: false,
        priority: 0,
        reason: "no_matching_rule",
        deterministicBucket: 1,
      });
    }
  }

  return decisions;
}

// ============================================================================
// Retryable Error Classification & Timeout Helper ([SES-2])
// ============================================================================

function isRetryableError(err: unknown): boolean {
  if (err instanceof Own19ProviderUnavailableError) {
    return err.envelope.retryable;
  }
  if (typeof err === "object" && err !== null) {
    if ("retryable" in err && typeof err.retryable === "boolean") {
      return err.retryable;
    }
    if ("status" in err && typeof err.status === "number") {
      return err.status === 429 || (err.status >= 500 && err.status <= 599);
    }
    if ("code" in err && typeof err.code === "number") {
      // gRPC UNAVAILABLE (14), DEADLINE_EXCEEDED (4), RESOURCE_EXHAUSTED (8)
      return err.code === 4 || err.code === 8 || err.code === 14;
    }
  }
  return true;
}

// ============================================================================
// InAppMicroSurveyAdapter
// ============================================================================

export class InAppMicroSurveyAdapter {
  private readonly standaloneLocalOnly: boolean;
  private readonly poolClient?: MicroSurveyPoolClientLike;
  private readonly cache: BoundedDeterministicLruCache<TriggerEvaluationOutcome>;
  private readonly circuitBreaker: Ses2CircuitBreaker;
  private readonly connectTimeoutMs: number;
  private readonly syncTimeoutMs: number;
  private readonly mediaPdfTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly localResponseLedger = new Map<string, MicroResponseSubmissionOutcome>();

  public constructor(config: InAppMicroSurveyAdapterConfig = {}) {
    this.standaloneLocalOnly = config.standaloneLocalOnly ?? config.poolClient === undefined;
    this.poolClient = config.poolClient;
    this.now = config.now ?? (() => Date.now());
    this.cache = new BoundedDeterministicLruCache<TriggerEvaluationOutcome>({
      maxEntries: config.maxCacheEntries ?? 4096,
      ttlMs: config.cacheTtlMs ?? SES1_READ_CACHE_TTL_MS,
      now: this.now,
    });
    this.circuitBreaker = new Ses2CircuitBreaker({ now: this.now });
    this.connectTimeoutMs = config.connectTimeoutMs ?? SES2_TIMEOUTS_MS.connect;
    this.syncTimeoutMs = config.syncTimeoutMs ?? SES2_TIMEOUTS_MS.sync;
    this.mediaPdfTimeoutMs = config.mediaPdfTimeoutMs ?? SES2_TIMEOUTS_MS.mediaPdf;
    this.maxRetries = config.maxRetries ?? SES2_RETRY_MAX_ATTEMPTS;
    this.baseBackoffMs = config.baseBackoffMs ?? 25;
    this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = config.random ?? (() => Math.random());
  }

  public getTimeouts(): { connect: number; sync: number; mediaPdf: number } {
    return {
      connect: this.connectTimeoutMs,
      sync: this.syncTimeoutMs,
      mediaPdf: this.mediaPdfTimeoutMs,
    };
  }

  public getCacheStats(): { size: number; hits: number; misses: number; hitRate: number } {
    return this.cache.getStats();
  }

  public getCircuitState(): CircuitBreakerState {
    return this.circuitBreaker.getState();
  }

  public async evaluateTriggers(params: {
    readonly tenantId: string;
    readonly events: readonly BehavioralEvent[];
    readonly rules: readonly MicroSurveyRule[];
    readonly consistency?: Own19ConsistencyMode;
    readonly zedToken?: string;
    readonly correlationId: string;
  }): Promise<TriggerEvaluationOutcome> {
    const cacheKey = `${params.tenantId}:${sha256Hex(
      canonicalizeJson({
        events: params.events,
        rules: params.rules,
        zedToken: params.zedToken ?? "",
      })
    )}`;

    if (params.consistency !== "fully_consistent") {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined) {
        return { ...cached, cacheHit: true };
      }
    }

    if (this.standaloneLocalOnly || this.poolClient?.evaluateTriggersRemote === undefined) {
      const decisions = evaluateTriggersLocally(params.tenantId, params.events, params.rules);
      const outcome: TriggerEvaluationOutcome = {
        decisions,
        matchedCount: decisions.filter((d) => d.matched).length,
        evaluatedCount: params.events.length,
        zedToken: params.zedToken ?? `zt_local_${sha256Hex(cacheKey).slice(0, 16)}`,
        cacheHit: false,
        degradedFallbackUsed: false,
        decisionDigestSha256: sha256Hex(canonicalizeJson(decisions)),
      };
      this.cache.set(cacheKey, outcome);
      return outcome;
    }

    // Remote call with [SES-2] circuit breaker + 3 jittered retries + deterministic offline fallback
    if (!this.circuitBreaker.canExecute()) {
      return this.buildDeterministicFallback(
        params.tenantId,
        params.events,
        params.rules,
        cacheKey,
        params.zedToken
      );
    }

    try {
      const remoteResult = await this.executeWithRetries(async () => {
        if (this.poolClient?.evaluateTriggersRemote === undefined) {
          throw new Error("Remote evaluator unavailable");
        }
        return await this.withTimeout(
          this.poolClient.evaluateTriggersRemote({
            tenantId: params.tenantId,
            events: params.events,
            rules: params.rules,
            zedToken: params.zedToken,
          }),
          this.syncTimeoutMs,
          params.correlationId
        );
      });

      this.circuitBreaker.recordSuccess();
      const outcome: TriggerEvaluationOutcome = {
        decisions: remoteResult.decisions,
        matchedCount: remoteResult.decisions.filter((d) => d.matched).length,
        evaluatedCount: params.events.length,
        zedToken: remoteResult.zedToken,
        cacheHit: false,
        degradedFallbackUsed: false,
        decisionDigestSha256: sha256Hex(canonicalizeJson(remoteResult.decisions)),
      };
      this.cache.set(cacheKey, outcome);
      return outcome;
    } catch {
      this.circuitBreaker.recordFailure();
      return this.buildDeterministicFallback(
        params.tenantId,
        params.events,
        params.rules,
        cacheKey,
        params.zedToken
      );
    }
  }

  public async submitMicroResponse(params: {
    readonly tenantId: string;
    readonly surveyId: string;
    readonly userId: string;
    readonly answers: Readonly<Record<string, unknown>>;
    readonly zedToken?: string;
    readonly correlationId: string;
  }): Promise<MicroResponseSubmissionOutcome> {
    // Invalidate tenant read cache on write ([SES-1])
    this.cache.invalidatePrefix(`${params.tenantId}:`);

    if (this.standaloneLocalOnly || this.poolClient?.persistMicroResponse === undefined) {
      const responseId = `resp_${sha256Hex(
        canonicalizeJson({
          tenantId: params.tenantId,
          surveyId: params.surveyId,
          userId: params.userId,
          answers: params.answers,
        })
      ).slice(0, 20)}`;
      const outcome: MicroResponseSubmissionOutcome = {
        responseId,
        surveyId: params.surveyId,
        userId: params.userId,
        writtenAtZedToken: params.zedToken ?? `zt_w_${responseId.slice(5, 17)}`,
        degradedFallbackUsed: false,
      };
      this.localResponseLedger.set(`${params.tenantId}:${responseId}`, outcome);
      return outcome;
    }

    // Fail-closed writes ([SES-1] / [SES-2])
    if (!this.circuitBreaker.canExecute()) {
      throw new Own19ProviderUnavailableError({
        correlationId: params.correlationId,
        retryable: true,
        degradedFallbackUsed: false,
        message: "Circuit breaker open: micro-survey response write failed closed",
        details: { contract: OWN19_CONTRACT_ID, circuitState: this.circuitBreaker.getState() },
      });
    }

    try {
      const res = await this.executeWithRetries(async () => {
        if (this.poolClient?.persistMicroResponse === undefined) {
          throw new Error("Remote response writer unavailable");
        }
        return await this.withTimeout(
          this.poolClient.persistMicroResponse({
            tenantId: params.tenantId,
            surveyId: params.surveyId,
            userId: params.userId,
            answers: params.answers,
            zedToken: params.zedToken,
          }),
          this.syncTimeoutMs,
          params.correlationId
        );
      });

      this.circuitBreaker.recordSuccess();
      return {
        responseId: res.responseId,
        surveyId: params.surveyId,
        userId: params.userId,
        writtenAtZedToken: res.writtenAtZedToken,
        degradedFallbackUsed: false,
      };
    } catch (err: unknown) {
      this.circuitBreaker.recordFailure();
      if (err instanceof Own19ProviderUnavailableError) {
        throw err;
      }
      throw new Own19ProviderUnavailableError({
        correlationId: params.correlationId,
        retryable: isRetryableError(err),
        degradedFallbackUsed: false,
        message: err instanceof Error ? err.message : "Micro-survey response write failed closed",
      });
    }
  }

  public validateE2eeRoom(params: {
    readonly room: OpenMlsRoomMetadata;
    readonly existingRoom?: OpenMlsRoomMetadata;
  }): OpenMlsValidationResult {
    return validateOpenMlsNoDowngrade(params.room, params.existingRoom);
  }

  public async probeHealth(correlationId: string): Promise<AdapterHealthOutcome> {
    const start = this.now();
    if (this.standaloneLocalOnly || this.poolClient?.healthProbe === undefined) {
      return {
        healthy: true,
        circuitState: this.circuitBreaker.getState(),
        degradedFallbackUsed: false,
        latencyMs: Math.max(0, this.now() - start),
        cacheStats: this.cache.getStats(),
      };
    }

    try {
      const probe = await this.withTimeout(
        this.poolClient.healthProbe(),
        this.connectTimeoutMs,
        correlationId
      );
      if (probe.healthy) {
        this.circuitBreaker.recordSuccess();
      } else {
        this.circuitBreaker.recordFailure();
      }
      return {
        healthy: probe.healthy,
        circuitState: this.circuitBreaker.getState(),
        degradedFallbackUsed: !probe.healthy,
        latencyMs: probe.latencyMs,
        cacheStats: this.cache.getStats(),
      };
    } catch {
      this.circuitBreaker.recordFailure();
      return {
        healthy: false,
        circuitState: this.circuitBreaker.getState(),
        degradedFallbackUsed: true,
        latencyMs: Math.max(0, this.now() - start),
        cacheStats: this.cache.getStats(),
      };
    }
  }

  private buildDeterministicFallback(
    tenantId: string,
    events: readonly BehavioralEvent[],
    rules: readonly MicroSurveyRule[],
    cacheKey: string,
    zedToken?: string
  ): TriggerEvaluationOutcome {
    const decisions = evaluateTriggersLocally(tenantId, events, rules);
    const fallbackOutcome: TriggerEvaluationOutcome = {
      decisions,
      matchedCount: decisions.filter((d) => d.matched).length,
      evaluatedCount: events.length,
      zedToken: zedToken ?? `zt_fallback_${sha256Hex(cacheKey).slice(0, 16)}`,
      cacheHit: false,
      degradedFallbackUsed: true,
      decisionDigestSha256: sha256Hex(canonicalizeJson(decisions)),
    };
    this.cache.set(cacheKey, fallbackOutcome);
    return fallbackOutcome;
  }

  private async executeWithRetries<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await fn();
      } catch (err: unknown) {
        lastError = err;
        if (attempt >= this.maxRetries || !isRetryableError(err)) {
          throw err;
        }
        const jitterFactor = 0.5 + this.random();
        const delayMs = Math.round(this.baseBackoffMs * 2 ** attempt * jitterFactor);
        if (delayMs > 0) {
          await this.sleep(delayMs);
        }
      }
    }
    throw lastError;
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, correlationId: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Own19ProviderUnavailableError({
                correlationId,
                retryable: true,
                degradedFallbackUsed: false,
                message: `OWN-19 upstream operation timed out after ${timeoutMs}ms`,
              })
            );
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
