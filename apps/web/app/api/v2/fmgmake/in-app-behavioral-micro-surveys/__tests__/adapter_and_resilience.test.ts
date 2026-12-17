import { performance } from "node:perf_hooks";
import { describe, expect, test, vi } from "vitest";
import {
  BoundedDeterministicLruCache,
  InAppMicroSurveyAdapter,
  Own19ProviderUnavailableError,
  Ses2CircuitBreaker,
} from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_adapter";
import {
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  SES2_TIMEOUTS_MS,
} from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_schema";

vi.unmock("crypto");
vi.unmock("node:crypto");

const SAMPLE_EVENTS = [
  {
    eventId: "ev_01",
    userId: "user_alice",
    eventName: "feature_exported",
    timestamp: "2026-12-16T01:00:00.000Z",
    attributes: { tier: "enterprise" },
  },
];

const SAMPLE_RULES = [
  {
    surveyId: "srv_csat_export",
    triggerEvent: "feature_exported",
    cooldownSeconds: 3600,
    samplingRate: 1,
    priority: 200,
    segmentFilter: { tier: "enterprise" },
  },
];

describe("R22-F02 Adapter Resilience, [SES-1] 60s LRU Cache, [SES-2] Retries/CircuitBreaker/Fallback", () => {
  test("verifies [SES-2] exact timeout configuration (1500ms / 5000ms / 30000ms)", () => {
    const adapter = new InAppMicroSurveyAdapter({ standaloneLocalOnly: true });
    expect(adapter.getTimeouts()).toEqual(SES2_TIMEOUTS_MS);
    expect(adapter.getTimeouts()).toEqual({ connect: 1500, sync: 5000, mediaPdf: 30_000 });
  });

  test("achieves >= 99.5% deterministic cache-hit rate on identical inputs and honors 60s TTL & fully_consistent bypass", async () => {
    let nowMs = 1_000_000;
    const adapter = new InAppMicroSurveyAdapter({
      standaloneLocalOnly: true,
      cacheTtlMs: 60_000,
      now: () => nowMs,
    });

    const first = await adapter.evaluateTriggers({
      tenantId: "tenant_cache",
      events: SAMPLE_EVENTS,
      rules: SAMPLE_RULES,
      correlationId: "corr-cache-0",
    });
    expect(first.cacheHit).toBe(false);
    expect(first.matchedCount).toBe(1);

    // 250 identical lookups -> 250/251 = 99.60% hit rate (>= 99.5%)
    for (let i = 0; i < 250; i += 1) {
      const hit = await adapter.evaluateTriggers({
        tenantId: "tenant_cache",
        events: SAMPLE_EVENTS,
        rules: SAMPLE_RULES,
        correlationId: `corr-cache-${i + 1}`,
      });
      expect(hit.cacheHit).toBe(true);
      expect(hit.decisionDigestSha256).toBe(first.decisionDigestSha256);
    }

    expect(adapter.getCacheStats().hitRate).toBeGreaterThanOrEqual(0.995);

    // fully_consistent bypasses cache
    const bypassed = await adapter.evaluateTriggers({
      tenantId: "tenant_cache",
      events: SAMPLE_EVENTS,
      rules: SAMPLE_RULES,
      consistency: "fully_consistent",
      correlationId: "corr-cache-bypass",
    });
    expect(bypassed.cacheHit).toBe(false);

    // Advance past 60s TTL -> expires
    nowMs += 60_001;
    const expired = await adapter.evaluateTriggers({
      tenantId: "tenant_cache",
      events: SAMPLE_EVENTS,
      rules: SAMPLE_RULES,
      correlationId: "corr-cache-expired",
    });
    expect(expired.cacheHit).toBe(false);

    // Bounded LRU eviction test
    const lru = new BoundedDeterministicLruCache<number>({ maxEntries: 2, ttlMs: 60_000 });
    lru.set("a", 1);
    lru.set("b", 2);
    expect(lru.get("a")).toBe(1);
    lru.set("c", 3); // evicts "b"
    expect(lru.get("b")).toBeUndefined();
    expect(lru.get("a")).toBe(1);
    expect(lru.get("c")).toBe(3);
  });

  test("retries 3 times with jitter on 429/5xx, falls back deterministically in < 500ms, and fails closed on writes", async () => {
    let evalAttempts = 0;
    const sleepCalls: number[] = [];
    const adapter = new InAppMicroSurveyAdapter({
      standaloneLocalOnly: false,
      baseBackoffMs: 1,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      random: () => 0.5,
      poolClient: {
        evaluateTriggersRemote: async () => {
          evalAttempts += 1;
          throw Object.assign(new Error("429 Too Many Requests"), { status: 429 });
        },
        persistMicroResponse: async () => {
          throw Object.assign(new Error("503 SpiceDB unavailable"), { status: 503 });
        },
      },
    });

    const t0 = performance.now();
    const fallbackRes = await adapter.evaluateTriggers({
      tenantId: "tenant_res",
      events: SAMPLE_EVENTS,
      rules: SAMPLE_RULES,
      correlationId: "corr-fallback-1",
    });
    const elapsedMs = performance.now() - t0;

    // 1 initial attempt + 3 jittered retries = 4 total attempts
    expect(evalAttempts).toBe(4);
    expect(sleepCalls).toHaveLength(3);
    expect(fallbackRes.degradedFallbackUsed).toBe(true);
    expect(fallbackRes.matchedCount).toBe(1);
    expect(elapsedMs).toBeLessThan(500);

    // Write MUST fail closed with OWN19_PROVIDER_UNAVAILABLE (503)
    let caught: unknown;
    try {
      await adapter.submitMicroResponse({
        tenantId: "tenant_res",
        surveyId: "srv_csat_export",
        userId: "user_alice",
        answers: { rating: 5 },
        correlationId: "corr-write-fc",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Own19ProviderUnavailableError);
    const err = caught as Own19ProviderUnavailableError;
    expect(err.httpStatus).toBe(503);
    expect(err.envelope.code).toBe(OWN19_PROVIDER_UNAVAILABLE_CODE);
    expect(err.envelope.correlation_id).toBe("corr-write-fc");
    expect(err.envelope.degraded_fallback_used).toBe(false);
  });

  test("opens circuit breaker after 5 failures within 30s, gates single HALF_OPEN probe at 15s, and closes on recovery", () => {
    let nowMs = 50_000;
    const breaker = new Ses2CircuitBreaker({
      failureThreshold: 5,
      windowMs: 30_000,
      probeIntervalMs: 15_000,
      now: () => nowMs,
    });

    expect(breaker.getState()).toBe("CLOSED");
    for (let i = 0; i < 4; i += 1) {
      breaker.recordFailure();
      expect(breaker.getState()).toBe("CLOSED");
    }
    breaker.recordFailure();
    expect(breaker.getState()).toBe("OPEN");
    expect(breaker.canExecute()).toBe(false);

    // Advance 15s -> HALF_OPEN allows strictly ONE probe at a time
    nowMs += 15_000;
    expect(breaker.getState()).toBe("HALF_OPEN");
    expect(breaker.canExecute()).toBe(true);
    expect(breaker.canExecute()).toBe(false);

    breaker.recordSuccess();
    expect(breaker.getState()).toBe("CLOSED");
    expect(breaker.canExecute()).toBe(true);
  });
});
