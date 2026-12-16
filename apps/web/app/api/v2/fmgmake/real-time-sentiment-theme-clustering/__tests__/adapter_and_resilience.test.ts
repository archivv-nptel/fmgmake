import { describe, expect, test } from "vitest";
import {
  RealTimeSentimentThemeAdapter,
  type SentimentModelPoolClientLike,
} from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_adapter";
import {
  F04_CONTRACT_VERSION,
  F04_SES2_FALLBACK_BUDGET_MS,
} from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_schema";
import {
  ChecksumMismatchError,
  IdempotencyConflictError,
  InMemoryF04StateStore,
  RealTimeSentimentThemeClusteringService,
  TenantIsolationError,
} from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_service";

function makePayload(text = "App crashed during billing upgrade") {
  return {
    schemaVersion: F04_CONTRACT_VERSION,
    surveyId: "surv_res_f04",
    maxThemes: 4,
    minConfidence: 0.5,
    responses: [{ responseId: "resp_1", text, locale: "en-US" }],
    webhookCallback: {
      url: "https://hooks.example.com/meridian/f04",
      signingKeyId: "kid_f04_prod",
    },
  };
}

describe("R22-F04 Adapter Resilience, Circuit Breaker & State Checksums", () => {
  test("falls back deterministically in <500ms when R38 pool degrades and opens circuit", async () => {
    let calls = 0;
    const failingPool: SentimentModelPoolClientLike = {
      async inferStructuredSentiment() {
        calls += 1;
        throw new Error("R38 inference pool overloaded");
      },
    };
    const adapter = new RealTimeSentimentThemeAdapter({
      poolClient: failingPool,
      failureThreshold: 2,
      openWindowMs: 30_000,
    });
    const service = new RealTimeSentimentThemeClusteringService({ adapter });

    const started = performance.now();
    const r1 = await service.executeClustering({
      tenantId: "tenant_f04",
      idempotencyKey: "idem_f04_1",
      correlationId: "corr_1",
      rawPayload: makePayload(),
    });
    expect(performance.now() - started).toBeLessThan(F04_SES2_FALLBACK_BUDGET_MS);
    expect(r1.status).toBe("DEGRADED_FALLBACK");
    expect(r1.degradedFallback).toBe(true);
    expect(r1.webhookReceipt?.dispatched).toBe(true);

    await service.executeClustering({
      tenantId: "tenant_f04",
      idempotencyKey: "idem_f04_2",
      correlationId: "corr_2",
      rawPayload: makePayload("Second degraded response with lag"),
    });
    expect(service.getPoolCircuitState()).toBe("OPEN");

    const callsAtOpen = calls;
    const r3 = await service.executeClustering({
      tenantId: "tenant_f04",
      idempotencyKey: "idem_f04_3",
      correlationId: "corr_3",
      rawPayload: makePayload("Third response under open circuit"),
    });
    expect(calls).toBe(callsAtOpen);
    expect(r3.fallbackReason).toBe("circuit_open");
  });

  test("verifies R38 pool spans, uses 10s read cache, and enforces ReBAC denial", async () => {
    let poolCalls = 0;
    const healthyPool: SentimentModelPoolClientLike = {
      async inferStructuredSentiment(input) {
        poolCalls += 1;
        const first = input.responses[0];
        return {
          scores: [
            {
              responseId: first.responseId,
              polarity: "negative",
              rawScore: -0.8,
              calibratedConfidence: 0.91,
              matchedThemes: ["reliability_bugs"],
              spans: [
                {
                  responseId: first.responseId,
                  startOffset: 0,
                  endOffset: 11,
                  quotedText: first.text.slice(0, 11),
                  verified: false,
                },
              ],
            },
          ],
          themes: [
            {
              clusterId: "thm_ai_1",
              theme: "reliability_bugs",
              mentionCount: 1,
              dominantPolarity: "negative",
              averageSentiment: -0.8,
              calibratedConfidence: 0.91,
              groundedSpans: [
                {
                  responseId: first.responseId,
                  startOffset: 0,
                  endOffset: 11,
                  quotedText: first.text.slice(0, 11),
                  verified: false,
                },
              ],
            },
          ],
        };
      },
      async checkRebacPermission({ tenantId }) {
        return tenantId !== "tenant_denied";
      },
    };

    const adapter = new RealTimeSentimentThemeAdapter({ poolClient: healthyPool, cacheTtlMs: 10_000 });
    const service = new RealTimeSentimentThemeClusteringService({ adapter });

    const r1 = await service.executeClustering({
      tenantId: "tenant_ok",
      idempotencyKey: "idem_ok_1",
      correlationId: "corr_ok_1",
      rawPayload: makePayload(),
    });
    expect(r1.status).toBe("COMPLETED");
    expect(r1.scores[0]?.spans[0]?.verified).toBe(true);
    expect(poolCalls).toBe(1);

    await service.executeClustering({
      tenantId: "tenant_ok",
      idempotencyKey: "idem_ok_2",
      correlationId: "corr_ok_2",
      rawPayload: makePayload(),
    });
    expect(poolCalls).toBe(1);

    await expect(
      service.executeClustering({
        tenantId: "tenant_denied",
        idempotencyKey: "idem_denied_1",
        correlationId: "corr_denied",
        rawPayload: makePayload(),
      })
    ).rejects.toThrow(TenantIsolationError);
  });

  test("detects audit_checksum tampering and Idempotency-Key payload conflicts", async () => {
    const store = new InMemoryF04StateStore();
    const service = new RealTimeSentimentThemeClusteringService({ store });

    const r1 = await service.executeClustering({
      tenantId: "tenant_chk",
      idempotencyKey: "idem_chk_1",
      correlationId: "corr_chk_1",
      rawPayload: makePayload("Initial response"),
    });
    expect(r1.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

    await expect(
      service.executeClustering({
        tenantId: "tenant_chk",
        idempotencyKey: "idem_chk_1",
        correlationId: "corr_chk_2",
        rawPayload: makePayload("Changed response"),
      })
    ).rejects.toThrow(IdempotencyConflictError);

    store.tamperChecksum("tenant_chk", "idem_chk_1", "f".repeat(64));
    await expect(
      service.executeClustering({
        tenantId: "tenant_chk",
        idempotencyKey: "idem_chk_1",
        correlationId: "corr_chk_3",
        rawPayload: makePayload("Initial response"),
      })
    ).rejects.toThrow(ChecksumMismatchError);
  });
});
