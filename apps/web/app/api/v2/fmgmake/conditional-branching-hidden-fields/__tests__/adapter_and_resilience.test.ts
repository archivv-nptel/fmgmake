import { describe, expect, test } from "vitest";
import {
  ConditionalGovernanceAdapter,
  type ConditionalPoolClientLike,
} from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_adapter";
import {
  F05_CONTRACT_VERSION,
  F05_FALLBACK_BUDGET_MS,
  evaluateConditionalDag,
  sha256Hex,
} from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_schema";
import {
  AuditChainTamperError,
  ChecksumMismatchError,
  ConditionalBranchingHiddenFieldsService,
  IdempotencyConflictError,
  InMemoryF05StateStore,
  TenantIsolationError,
} from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_service";

function makeSampleRequest(ruleSetId = "rs_adapter_01", nps = 10) {
  return {
    schemaVersion: F05_CONTRACT_VERSION,
    ruleSetId,
    surveyId: "surv_adapter_01",
    currentNodeId: "q_start",
    answers: { nps },
    incomingHiddenFields: { campaign: "winter_26" },
    rules: [
      {
        nodeId: "rule_vip",
        priority: 10,
        dependsOn: [],
        predicates: [{ field: "nps", operator: "gte" as const, value: 9 }],
        matchMode: "all" as const,
        targetQuestionId: "q_vip",
        hiddenFieldActions: [
          { key: "tier", mode: "inject" as const, value: "gold", classification: "internal" as const },
        ],
        failClosed: true,
      },
    ],
  };
}

describe("R22-F05 Adapter Resilience, [SES-1] Cache, [SES-2] Fallback & Service State Integrity", () => {
  test("serves healthy pool attestations and hits [SES-1] read cache on repeat checks", async () => {
    let remoteCalls = 0;
    let rebacCalls = 0;
    const poolClient: ConditionalPoolClientLike = {
      async checkRebacGrpc() {
        rebacCalls += 1;
        return true;
      },
      async attestPolicyEvaluation(input) {
        remoteCalls += 1;
        return {
          approved: true,
          attestationDigest: sha256Hex(`pool_ok:${input.outcome.evaluationDigest}`),
        };
      },
    };

    const adapter = new ConditionalGovernanceAdapter({ poolClient });
    const req = makeSampleRequest();
    const outcome = evaluateConditionalDag({
      ...req,
      streamMode: "json",
    });

    const first = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_a",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "corr_1",
    });
    expect(first.degradedFallback).toBe(false);
    expect(first.source).toBe("formbricks_pool");
    expect(first.cacheHit).toBe(false);
    expect(remoteCalls).toBe(1);

    const second = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_a",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "corr_2",
    });
    expect(second.cacheHit).toBe(true);
    expect(second.attestationDigest).toBe(first.attestationDigest);
    expect(remoteCalls).toBe(1);

    const grpc1 = await adapter.checkRebacGrpc({
      tenantId: "tenant_a",
      ruleSetId: req.ruleSetId,
      action: "conditional:evaluate",
    });
    const grpc2 = await adapter.checkRebacGrpc({
      tenantId: "tenant_a",
      ruleSetId: req.ruleSetId,
      action: "conditional:evaluate",
    });
    expect(grpc1.allowed).toBe(true);
    expect(grpc1.cached).toBe(false);
    expect(grpc2.cached).toBe(true);
    expect(rebacCalls).toBe(1);
  });

  test("opens circuit breaker on pool failures, falls back in <500ms, and recovers via HALF_OPEN", async () => {
    let nowMs = 1_000_000;
    let shouldFail = true;
    const poolClient: ConditionalPoolClientLike = {
      async attestPolicyEvaluation(input) {
        if (shouldFail) {
          throw new Error("formbricks_pool_503");
        }
        return {
          approved: true,
          attestationDigest: sha256Hex(`recovered:${input.outcome.evaluationDigest}`),
        };
      },
    };

    const adapter = new ConditionalGovernanceAdapter({
      poolClient,
      failureThreshold: 2,
      openWindowMs: 5_000,
      now: () => nowMs,
    });

    const req = makeSampleRequest("rs_cb_test");
    const outcome = evaluateConditionalDag({ ...req, streamMode: "json" });

    const fail1 = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_cb",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "c1",
    });
    expect(fail1.degradedFallback).toBe(true);
    expect(fail1.circuitState).toBe("CLOSED");

    const fail2 = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_cb",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "c2",
    });
    expect(fail2.degradedFallback).toBe(true);
    expect(fail2.circuitState).toBe("OPEN");

    // While OPEN, bypasses pool immediately
    const openFallback = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_cb",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "c3",
    });
    expect(openFallback.fallbackReason).toBe("circuit_open");
    expect(openFallback.latencyMs).toBeLessThan(F05_FALLBACK_BUDGET_MS);

    // Advance clock past open window -> HALF_OPEN -> CLOSED on success
    nowMs += 6_000;
    expect(adapter.getCircuitState()).toBe("HALF_OPEN");
    shouldFail = false;

    const recovered = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_cb",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "c4",
    });
    expect(recovered.degradedFallback).toBe(false);
    expect(recovered.circuitState).toBe("CLOSED");
  });

  test("enforces <500ms [SES-2] deterministic fallback when Formbricks pool hangs past timeout", async () => {
    const slowPool: ConditionalPoolClientLike = {
      async attestPolicyEvaluation() {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        return { approved: true, attestationDigest: "a".repeat(64) };
      },
    };
    const adapter = new ConditionalGovernanceAdapter({
      poolClient: slowPool,
      callTimeoutMs: 40,
    });
    const req = makeSampleRequest("rs_timeout");
    const outcome = evaluateConditionalDag({ ...req, streamMode: "json" });

    const started = performance.now();
    const res = await adapter.attestPolicyWithFallback({
      tenantId: "tenant_slow",
      ruleSetId: req.ruleSetId,
      surveyId: req.surveyId,
      outcome,
      correlationId: "corr_timeout",
    });
    const elapsed = performance.now() - started;

    expect(res.degradedFallback).toBe(true);
    expect(res.fallbackReason).toContain("timed out");
    expect(elapsed).toBeLessThan(F05_FALLBACK_BUDGET_MS);
  });

  test("enforces idempotency replay, conflict (409), checksum tamper detection, and audit chain tamper detection", async () => {
    const store = new InMemoryF05StateStore();
    const service = new ConditionalBranchingHiddenFieldsService({ store });

    const payload = makeSampleRequest("rs_idem_01", 10);
    const first = await service.evaluateBranchingAndHiddenFields({
      tenantId: "tenant_sec",
      idempotencyKey: "idem_key_1",
      correlationId: "corr_1",
      rawPayload: payload,
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.auditChainEntry.sequence).toBe(1);

    // Exact replay returns cached stored result
    const replay = await service.evaluateBranchingAndHiddenFields({
      tenantId: "tenant_sec",
      idempotencyKey: "idem_key_1",
      correlationId: "corr_2",
      rawPayload: payload,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.auditChecksum).toBe(first.auditChecksum);

    // Same key + different payload -> IdempotencyConflictError
    await expect(
      service.evaluateBranchingAndHiddenFields({
        tenantId: "tenant_sec",
        idempotencyKey: "idem_key_1",
        correlationId: "corr_3",
        rawPayload: makeSampleRequest("rs_idem_01", 2),
      })
    ).rejects.toThrow(IdempotencyConflictError);

    // Tampered storage checksum -> ChecksumMismatchError
    store.tamperChecksum("tenant_sec", "idem_key_1", "f".repeat(64));
    await expect(
      service.evaluateBranchingAndHiddenFields({
        tenantId: "tenant_sec",
        idempotencyKey: "idem_key_1",
        correlationId: "corr_4",
        rawPayload: payload,
      })
    ).rejects.toThrow(ChecksumMismatchError);

    // Tampered audit chain -> AuditChainTamperError on next write
    service.tamperAuditChainForTesting("tenant_sec", 0, "e".repeat(64));
    const report = await service.getAdminAuditReport("tenant_sec");
    expect(report.auditChain.valid).toBe(false);

    await expect(
      service.evaluateBranchingAndHiddenFields({
        tenantId: "tenant_sec",
        idempotencyKey: "idem_key_2",
        correlationId: "corr_5",
        rawPayload: payload,
      })
    ).rejects.toThrow(AuditChainTamperError);
  });

  test("rejects execution when OWN-19 gRPC ReBAC denies permission", async () => {
    const denyingPool: ConditionalPoolClientLike = {
      async checkRebacGrpc() {
        return false;
      },
      async attestPolicyEvaluation(input) {
        return { approved: true, attestationDigest: sha256Hex(input.outcome.evaluationDigest) };
      },
    };
    const service = new ConditionalBranchingHiddenFieldsService({
      adapter: new ConditionalGovernanceAdapter({ poolClient: denyingPool }),
    });

    await expect(
      service.evaluateBranchingAndHiddenFields({
        tenantId: "tenant_denied",
        idempotencyKey: "idem_denied",
        correlationId: "corr_denied",
        rawPayload: makeSampleRequest("rs_denied"),
      })
    ).rejects.toThrow(TenantIsolationError);
  });
});
