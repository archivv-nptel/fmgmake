import { performance } from "node:perf_hooks";
import { describe, expect, test, vi } from "vitest";
import {
  Own19ProviderUnavailableError,
  SharedAuthzedRebacAdapter,
  StandaloneLocalRbacEvaluator,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import {
  type RebacAstNode,
  validateAndCompilePolicyDag,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_schema";
import { createSharedAuthzedRebacService } from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_service";

vi.unmock("crypto");
vi.unmock("node:crypto");

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1));
  return sortedValues[idx] ?? 0;
}

const MAX_RSS_BYTES = 1.2 * 1024 * 1024 * 1024; // 1.2 GB

describe("R22-F01 Automated SLA Benchmarks (Latency, Throughput, Memory & Degraded Fallback)", () => {
  test("meets P95 < 180ms, throughput >= 500 ops/sec over 500 control ops, and RSS <= 1.2 GB", async () => {
    const localEvaluator = new StandaloneLocalRbacEvaluator();
    localEvaluator.grantRole("tenant_bench", "organization", "org_1", "owner", "user", "u_owner");
    localEvaluator.grantRole("tenant_bench", "workspace", "ws_1", "organization", "organization", "org_1");

    const adapter = new SharedAuthzedRebacAdapter({
      localEvaluator,
      standaloneLocalOnly: true,
    });

    const service = createSharedAuthzedRebacService({ adapter });

    const sampleDag: { nodes: RebacAstNode[] } = {
      nodes: [
        { id: "org", kind: "definition", label: "organization", dependsOn: [] },
        { id: "team_a", kind: "relation", label: "team#a", dependsOn: ["org"] },
        { id: "team_b", kind: "relation", label: "team#b", dependsOn: ["org"] },
        { id: "ws", kind: "permission", label: "workspace#read", dependsOn: ["team_a", "team_b"] },
        { id: "survey", kind: "check", label: "survey#read_v2", dependsOn: ["ws"] },
      ],
    };

    // Warm up JIT
    validateAndCompilePolicyDag(sampleDag);
    await service.execute({
      authenticatedTenantId: "tenant_bench",
      idempotencyKey: "bench-warmup-0",
      correlationId: "corr-warmup",
      rawBody: {
        schemaVersion: "v1",
        tenant_id: "tenant_bench",
        payload: {
          operation: "check_permission",
          resource: { objectType: "workspace", objectId: "ws_1" },
          permission: "read",
          subject: { object: { objectType: "user", objectId: "u_owner" } },
          consistency: "minimize_latency",
        },
      },
    });

    const totalOps = 500;
    const latenciesMs: number[] = [];
    const benchStart = performance.now();

    for (let i = 0; i < totalOps; i++) {
      const opStart = performance.now();

      if (i % 2 === 0) {
        const res = await service.execute({
          authenticatedTenantId: "tenant_bench",
          idempotencyKey: `bench-check-${i}`,
          correlationId: `corr-bench-${i}`,
          rawBody: {
            schemaVersion: "v1",
            tenant_id: "tenant_bench",
            payload: {
              operation: "check_permission",
              resource: { objectType: "workspace", objectId: "ws_1" },
              permission: "read",
              subject: { object: { objectType: "user", objectId: "u_owner" } },
              consistency: "minimize_latency",
            },
          },
        });
        expect(res.httpStatus).toBe(200);
        expect(res.state.audit_checksum).toHaveLength(64);
      } else {
        const res = await service.execute({
          authenticatedTenantId: "tenant_bench",
          idempotencyKey: `bench-dag-${i}`,
          correlationId: `corr-bench-${i}`,
          rawBody: {
            schemaVersion: "v1",
            tenant_id: "tenant_bench",
            payload: {
              operation: "compile_policy_dag",
              dag: sampleDag,
            },
          },
        });
        expect(res.httpStatus).toBe(200);
        expect(res.state.audit_checksum).toHaveLength(64);
      }

      latenciesMs.push(performance.now() - opStart);
    }

    const totalElapsedMs = performance.now() - benchStart;
    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const p95Ms = percentile(sorted, 95);
    const throughputOpsPerSec = (totalOps / totalElapsedMs) * 1000;
    const rssBytes = process.memoryUsage().rss;

    expect(p95Ms).toBeLessThan(180);
    expect(throughputOpsPerSec).toBeGreaterThanOrEqual(500);
    expect(rssBytes).toBeLessThanOrEqual(MAX_RSS_BYTES);
  });

  test("maintains degraded fallback latency < 500ms (P95 & max) under OWN19_PROVIDER_UNAVAILABLE fault injection", async () => {
    const localEvaluator = new StandaloneLocalRbacEvaluator();
    localEvaluator.grantRole("tenant_fault", "organization", "org_f", "manager", "user", "u_mgr");
    localEvaluator.grantRole("tenant_fault", "workspace", "ws_f", "organization", "organization", "org_f");

    const adapter = new SharedAuthzedRebacAdapter({
      localEvaluator,
      baseBackoffMs: 0,
      sleep: async () => undefined,
      authzedClient: {
        checkPermission: async () => {
          throw new Own19ProviderUnavailableError({
            correlationId: "corr-sla-fault",
            message: "Fault-injected SpiceDB outage",
          });
        },
        writeRelationships: async () => {
          throw new Own19ProviderUnavailableError({
            correlationId: "corr-sla-fault",
            message: "Fault-injected SpiceDB outage",
          });
        },
      },
    });

    const iterations = 100;
    const degradedLatenciesMs: number[] = [];

    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      const decision = await adapter.checkPermission({
        tenantId: "tenant_fault",
        check: {
          resource: { objectType: "workspace", objectId: "ws_f" },
          permission: "manage",
          subject: { objectType: "user", objectId: "u_mgr" },
          consistency: "fully_consistent",
        },
        correlationId: `corr-sla-fault-${i}`,
      });
      degradedLatenciesMs.push(performance.now() - start);

      expect(decision.allowed).toBe(false);
      expect(decision.degradedFallbackUsed).toBe(true);
    }

    const sorted = [...degradedLatenciesMs].sort((a, b) => a - b);
    const p95DegradedMs = percentile(sorted, 95);
    const maxDegradedMs = sorted[sorted.length - 1] ?? 0;

    expect(p95DegradedMs).toBeLessThan(500);
    expect(maxDegradedMs).toBeLessThan(500);
    expect(process.memoryUsage().rss).toBeLessThanOrEqual(MAX_RSS_BYTES);
  });
});
