import { describe, expect, test } from "vitest";
import {
  AiConversationalProbingAdapter,
  type ProbingPoolClientLike,
} from "../../../../../../../../core/ai/ai_conversational_survey_probing_adapter";
import {
  F03_CONTRACT_VERSION,
  F03_FALLBACK_BUDGET_MS,
} from "../../../../../../../../core/ai/ai_conversational_survey_probing_schema";
import {
  AiConversationalSurveyProbingService,
  ChecksumMismatchError,
  IdempotencyConflictError,
  InMemoryF03StateStore,
  TenantIsolationError,
} from "../../../../../../../../core/ai/ai_conversational_survey_probing_service";

function makeBasePayload(prompt = "Pricing felt unclear during upgrade") {
  return {
    schemaVersion: F03_CONTRACT_VERSION,
    sessionId: "sess_resilience_01",
    surveyId: "surv_resilience_01",
    respondentPrompt: prompt,
    maxProbes: 2,
    deltas: [
      {
        opId: "op_res_1",
        nodeId: "node_web_1",
        lamportClock: 1,
        vectorClock: { node_web_1: 1 },
        fieldPath: "q1.feedback",
        value: prompt,
        deleted: false,
      },
    ],
  };
}

describe("R22-F03 Adapter Resilience, Circuit Breaker & Checksummed State Transitions", () => {
  test("triggers <500ms [SES-2] deterministic fallback when pool degrades and trips circuit breaker", async () => {
    let calls = 0;
    const failingPool: ProbingPoolClientLike = {
      async generateProbes() {
        calls += 1;
        throw new Error("Simulated Formbricks pool exhaustion");
      },
    };

    const adapter = new AiConversationalProbingAdapter({
      poolClient: failingPool,
      failureThreshold: 2,
      openWindowMs: 30_000,
    });
    const service = new AiConversationalSurveyProbingService({ adapter });

    const started = performance.now();
    const r1 = await service.executeProbingSync({
      tenantId: "tenant_fb",
      idempotencyKey: "idem_fb_1",
      correlationId: "corr_fb_1",
      rawPayload: makeBasePayload(),
    });
    const elapsed1 = performance.now() - started;

    expect(r1.status).toBe("DEGRADED_FALLBACK");
    expect(r1.degradedFallback).toBe(true);
    expect(r1.probes).toHaveLength(2);
    expect(r1.probes[0]?.source).toBe("ses2_deterministic_fallback");
    expect(elapsed1).toBeLessThan(F03_FALLBACK_BUDGET_MS);

    // Second failure opens circuit
    await service.executeProbingSync({
      tenantId: "tenant_fb",
      idempotencyKey: "idem_fb_2",
      correlationId: "corr_fb_2",
      rawPayload: makeBasePayload("Second degraded turn"),
    });
    expect(service.getPoolCircuitState()).toBe("OPEN");

    // Third call short-circuits immediately without invoking failingPool again
    const callsBeforeOpen = calls;
    const r3 = await service.executeProbingSync({
      tenantId: "tenant_fb",
      idempotencyKey: "idem_fb_3",
      correlationId: "corr_fb_3",
      rawPayload: makeBasePayload("Third turn under OPEN circuit"),
    });
    expect(calls).toBe(callsBeforeOpen);
    expect(r3.degradedFallback).toBe(true);
    expect(r3.fallbackReason).toBe("circuit_open");
  });

  test("caches healthy AI pool probe responses within 10s TTL and enforces OWN-19 ReBAC denial", async () => {
    let poolCalls = 0;
    const healthyPool: ProbingPoolClientLike = {
      async generateProbes(input) {
        poolCalls += 1;
        return [
          {
            probeId: "probe_ai_1",
            question: `Can you elaborate on "${input.respondentPrompt}"?`,
            rationale: "AI contextual follow-up",
            targetFieldPath: "q1.feedback",
            confidence: 0.94,
            source: "ai_engine",
          },
        ];
      },
      async checkRebacPermission({ tenantId }) {
        return tenantId !== "tenant_blocked";
      },
    };

    const adapter = new AiConversationalProbingAdapter({ poolClient: healthyPool, cacheTtlMs: 10_000 });
    const service = new AiConversationalSurveyProbingService({ adapter });

    const first = await service.executeProbingSync({
      tenantId: "tenant_ok",
      idempotencyKey: "idem_ok_1",
      correlationId: "corr_ok_1",
      rawPayload: makeBasePayload(),
    });
    expect(first.status).toBe("COMPLETED");
    expect(first.degradedFallback).toBe(false);
    expect(first.probes[0]?.source).toBe("ai_engine");
    expect(poolCalls).toBe(1);

    // Different idempotency key, identical logical state & prompt -> read cache hit!
    const second = await service.executeProbingSync({
      tenantId: "tenant_ok",
      idempotencyKey: "idem_ok_2",
      correlationId: "corr_ok_2",
      rawPayload: makeBasePayload(),
    });
    expect(second.status).toBe("COMPLETED");
    expect(poolCalls).toBe(1);

    // ReBAC denied tenant -> TenantIsolationError
    await expect(
      service.executeProbingSync({
        tenantId: "tenant_blocked",
        idempotencyKey: "idem_blocked_1",
        correlationId: "corr_blocked",
        rawPayload: makeBasePayload(),
      })
    ).rejects.toThrow(TenantIsolationError);
  });

  test("detects audit_checksum tampering and Idempotency-Key payload conflicts", async () => {
    const store = new InMemoryF03StateStore();
    const service = new AiConversationalSurveyProbingService({ store });

    const original = await service.executeProbingSync({
      tenantId: "tenant_chk",
      idempotencyKey: "idem_chk_1",
      correlationId: "corr_chk_1",
      rawPayload: makeBasePayload("Original answer"),
    });
    expect(original.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

    // Same key + different payload -> IdempotencyConflictError
    await expect(
      service.executeProbingSync({
        tenantId: "tenant_chk",
        idempotencyKey: "idem_chk_1",
        correlationId: "corr_chk_2",
        rawPayload: makeBasePayload("Mutated answer"),
      })
    ).rejects.toThrow(IdempotencyConflictError);

    // Tamper stored audit_checksum -> ChecksumMismatchError on replay
    store.tamperChecksum("tenant_chk", "idem_chk_1", "0".repeat(64));
    await expect(
      service.executeProbingSync({
        tenantId: "tenant_chk",
        idempotencyKey: "idem_chk_1",
        correlationId: "corr_chk_3",
        rawPayload: makeBasePayload("Original answer"),
      })
    ).rejects.toThrow(ChecksumMismatchError);
  });
});
