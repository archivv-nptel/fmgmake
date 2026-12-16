import { describe, expect, test } from "vitest";
import {
  type AuthzedRebacGrpcClientLike,
  AuthzedRebacTenantIsolationAdapter,
} from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_adapter";
import {
  F09_CONTRACT_VERSION,
  TenantRateLimitExceededError,
} from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_schema";
import {
  AuditChecksumTamperError,
  AuthzedRebacTenantIsolationService,
  IdempotencyConflictError,
  InMemoryF09StateStore,
  verifyF09StateRecordChecksum,
} from "../../../../../../../../auth/rebac/r22_authzed_rebac_tenant_isolation_service";

describe("R22-F09 sliding-window circuit breaker (5/30s), adaptive token bucket, and transactional outbox replay", () => {
  test("trips sliding-window circuit breaker at 5 failures within 30s, isolates shards, and replays outbox on recovery", async () => {
    let clockMs = 2_000_000;
    let shardFailing = true;
    const replayedIds: string[] = [];

    const grpcClient: AuthzedRebacGrpcClientLike = {
      async checkPermission(params) {
        if (params.check.shardId === "shard-a" && shardFailing) {
          throw new Error("grpc_unavailable");
        }
        return true;
      },
      async replayOutboxEntry(entry) {
        replayedIds.push(entry.outboxId);
      },
    };

    const adapter = new AuthzedRebacTenantIsolationAdapter({
      grpcClient,
      now: () => clockMs,
    });

    for (let i = 0; i < 4; i += 1) {
      const dec = await adapter.evaluateRebacCheck({
        tenantId: "tenant_sw",
        correlationId: `corr_${i}`,
        check: {
          checkId: `chk_fail_${i}`,
          subjectType: "user",
          subjectId: "u1",
          resourceType: "survey",
          resourceId: "s1",
          resourceTenantId: "tenant_sw",
          permission: "read",
          shardId: "shard-a",
          consistency: "minimize_latency",
        },
      });
      expect(dec.degraded).toBe(true);
      expect(dec.outboxEnqueued).toBe(true);
      expect(adapter.getShardCircuitState("shard-a")).toBe("CLOSED");
      clockMs += 1_000;
    }

    const fifth = await adapter.evaluateRebacCheck({
      tenantId: "tenant_sw",
      correlationId: "corr_5",
      check: {
        checkId: "chk_fail_5",
        subjectType: "user",
        subjectId: "u1",
        resourceType: "survey",
        resourceId: "s1",
        resourceTenantId: "tenant_sw",
        permission: "write",
        shardId: "shard-a",
        consistency: "minimize_latency",
      },
    });
    expect(fifth.allowed).toBe(false);
    expect(adapter.getShardCircuitState("shard-a")).toBe("OPEN");
    expect(adapter.getShardCircuitState("shard-b")).toBe("CLOSED");
    expect(adapter.countOpenShardCircuits()).toBe(1);

    clockMs += 31_000;
    expect(adapter.getShardCircuitState("shard-a")).toBe("HALF_OPEN");
    shardFailing = false;

    const recovered = await adapter.evaluateRebacCheck({
      tenantId: "tenant_sw",
      correlationId: "corr_recover",
      check: {
        checkId: "chk_recover",
        subjectType: "user",
        subjectId: "u1",
        resourceType: "survey",
        resourceId: "s1",
        resourceTenantId: "tenant_sw",
        permission: "export",
        shardId: "shard-a",
        consistency: "at_least_as_fresh",
      },
    });
    expect(recovered.allowed).toBe(true);
    expect(recovered.decisionSource).toBe("AUTHZED_GRPC");
    expect(adapter.getShardCircuitState("shard-a")).toBe("CLOSED");

    const replayedFirst = await adapter.replayPendingOutbox("tenant_sw");
    expect(replayedFirst).toBe(5);
    expect(replayedIds).toHaveLength(5);

    const replayedSecond = await adapter.replayPendingOutbox("tenant_sw");
    expect(replayedSecond).toBe(0);
  });

  test("enforces adaptive token-bucket rate limit and refills over time", () => {
    let clockMs = 1_000_000;
    const adapter = new AuthzedRebacTenantIsolationAdapter({
      bucketCapacity: 5,
      refillTokensPerSec: 2,
      now: () => clockMs,
    });

    adapter.consumeAdaptiveRateLimit("tenant_rl", 3);
    adapter.consumeAdaptiveRateLimit("tenant_rl", 2);
    expect(() => adapter.consumeAdaptiveRateLimit("tenant_rl", 1)).toThrow(TenantRateLimitExceededError);

    clockMs += 1_500;
    expect(() => adapter.consumeAdaptiveRateLimit("tenant_rl", 2)).not.toThrow();
  });

  test("enforces cross-tenant deny, idempotency replay/conflict, and fmgmake_reliability_incidents_f09 tamper detection", async () => {
    const store = new InMemoryF09StateStore();
    const adapter = new AuthzedRebacTenantIsolationAdapter({
      grpcClient: {
        async checkPermission() {
          return true;
        },
        async replayOutboxEntry() {
          return;
        },
      },
    });
    const service = new AuthzedRebacTenantIsolationService({ adapter, stateStore: store });

    const payload = {
      schemaVersion: F09_CONTRACT_VERSION,
      policyVersion: "own19-v2",
      checks: [
        {
          checkId: "chk_same_tenant",
          subjectType: "user",
          subjectId: "u1",
          resourceType: "survey",
          resourceId: "s1",
          resourceTenantId: "tenant_a",
          permission: "export",
        },
        {
          checkId: "chk_cross_tenant",
          subjectType: "user",
          subjectId: "u1",
          resourceType: "survey",
          resourceId: "s2",
          resourceTenantId: "tenant_b",
          permission: "read",
        },
      ],
    };

    const first = await service.evaluateTenantRebacBatch({
      tenantId: "tenant_a",
      idempotencyKey: "idem_f09_01",
      correlationId: "corr_01",
      rawPayload: payload,
    });
    expect(first.replayed).toBe(false);
    expect(first.metrics.allowedCount).toBe(1);
    expect(first.metrics.deniedCount).toBe(1);
    expect(first.decisions[1].decisionSource).toBe("TENANT_ISOLATION_DENY");
    expect(verifyF09StateRecordChecksum(first.stateRecord)).toBe(true);
    expect(first.cloudEvent.type).toBe("com.meridian.r22.r22_authzed_rebac_tenant_isolation.v1");

    const replay = await service.evaluateTenantRebacBatch({
      tenantId: "tenant_a",
      idempotencyKey: "idem_f09_01",
      correlationId: "corr_02",
      rawPayload: payload,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.stateRecord.audit_checksum).toBe(first.stateRecord.audit_checksum);

    await expect(
      service.evaluateTenantRebacBatch({
        tenantId: "tenant_a",
        idempotencyKey: "idem_f09_01",
        correlationId: "corr_03",
        rawPayload: { ...payload, policyVersion: "own19-v3" },
      })
    ).rejects.toThrow(IdempotencyConflictError);

    store.upsert({ ...first.stateRecord, status: "FAILED" });
    expect(() => service.listTenantStateRecords("tenant_a")).toThrow(AuditChecksumTamperError);
  });
});
