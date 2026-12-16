/**
 * R22-F10: Pareto Cost-Latency-Quality Router, SES-2 Fallback & Service Unit Tests
 * Part of #7 (R22-F10)
 */
import { describe, expect, test } from "vitest";
import {
  InMemoryRoutingTraceRepository,
  R38ThinAdapter,
  computeParetoFrontier,
  dominatesCandidate,
  routeWithPareto,
} from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_adapter";
import {
  DEFAULT_CANDIDATE_MODELS,
  IdempotencyConflictError,
  NoEligibleModelError,
  OPENMLS_ALLOWED_CIPHERSUITES,
  OpenMlsDowngradeError,
  R22_F10_CLOUDEVENT_TYPE,
  R22_F10_ENTITY_NAME,
  RebacPermissionDeniedError,
  type TCandidateModel,
  TenantForbiddenError,
  TenantUnauthorizedError,
  sha256Hex,
} from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_schema";
import { R38UnifiedAiRouterService } from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_service";

describe("R22-F10 Pareto Cost-Latency-Quality Router", () => {
  test("eliminates strictly dominated candidates from the Pareto frontier", () => {
    const balanced = DEFAULT_CANDIDATE_MODELS[1];
    const dominated = DEFAULT_CANDIDATE_MODELS[3];
    expect(dominatesCandidate(balanced, dominated)).toBe(true);
    expect(dominatesCandidate(dominated, balanced)).toBe(false);

    const frontier = computeParetoFrontier(DEFAULT_CANDIDATE_MODELS);
    expect(frontier).toHaveLength(3);
    expect(frontier.map((m) => m.modelId)).not.toContain("r38-legacy-dominated-v1");
  });

  test("selects optimal candidates deterministically for all four routing profiles", () => {
    const lowestCost = routeWithPareto(DEFAULT_CANDIDATE_MODELS, "lowest_cost");
    expect(lowestCost.selected.modelId).toBe("r38-nano-fast-v1");
    expect(lowestCost.dominatedCount).toBe(1);

    const lowestLatency = routeWithPareto(DEFAULT_CANDIDATE_MODELS, "lowest_latency");
    expect(lowestLatency.selected.modelId).toBe("r38-nano-fast-v1");

    const highestQuality = routeWithPareto(DEFAULT_CANDIDATE_MODELS, "highest_quality");
    expect(highestQuality.selected.modelId).toBe("r38-frontier-max-v1");

    const balanced = routeWithPareto(DEFAULT_CANDIDATE_MODELS, "balanced");
    expect(balanced.selected.modelId).toBe("r38-balanced-pro-v1");
  });

  test("enforces tenant max cost, max latency, min quality, and provider constraints", () => {
    const customCandidates: TCandidateModel[] = [
      {
        modelId: "cheap-slow",
        provider: "provider-a",
        costPer1kTokensUsd: 0.001,
        estimatedLatencyMs: 600,
        qualityScore: 0.85,
        maxContextTokens: 128000,
        capabilities: ["chat"],
      },
      {
        modelId: "fast-mid",
        provider: "provider-b",
        costPer1kTokensUsd: 0.003,
        estimatedLatencyMs: 150,
        qualityScore: 0.89,
        maxContextTokens: 128000,
        capabilities: ["chat"],
      },
      {
        modelId: "expensive-best",
        provider: "provider-b",
        costPer1kTokensUsd: 0.02,
        estimatedLatencyMs: 200,
        qualityScore: 0.99,
        maxContextTokens: 128000,
        capabilities: ["chat"],
      },
    ];

    const constrained = routeWithPareto(customCandidates, "highest_quality", {
      maxCostPer1kTokensUsd: 0.005,
      maxLatencyMs: 300,
      minQualityScore: 0.8,
      allowedProviders: ["provider-b"],
    });
    expect(constrained.eligibleCount).toBe(1);
    expect(constrained.selected.modelId).toBe("fast-mid");
  });

  test("throws NoEligibleModelError (HTTP 422) when constraints filter out all models", () => {
    expect(() =>
      routeWithPareto(DEFAULT_CANDIDATE_MODELS, "balanced", {
        maxCostPer1kTokensUsd: 0.00001,
      })
    ).toThrow(NoEligibleModelError);
  });
});

describe("R22-F10 Service compliance: Idempotency, Tenant Isolation, OpenMLS, ReBAC & SES-2", () => {
  test("deduplicates identical Idempotency-Key replays and rejects conflicting payloads with 409", async () => {
    const service = new R38UnifiedAiRouterService({
      repository: new InMemoryRoutingTraceRepository(),
    });

    const first = await service.executeRouting(
      { tenantId: "tenant-alpha", idempotencyKey: "idem-001", nowMs: 1700000000000 },
      { prompt: "Summarize Q4 NPS results", routingProfile: "balanced" }
    );
    expect(first.idempotentReplay).toBe(false);
    expect(first.trace.audit_checksum).toBe(sha256Hex(first.trace.payload_json));
    expect(first.cloudEvent.specversion).toBe("1.0");
    expect(first.cloudEvent.type).toBe(R22_F10_CLOUDEVENT_TYPE);

    const replay = await service.executeRouting(
      { tenantId: "tenant-alpha", idempotencyKey: "idem-001", nowMs: 1700000001000 },
      { prompt: "Summarize Q4 NPS results", routingProfile: "balanced" }
    );
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.trace.id).toBe(first.trace.id);
    expect(replay.trace.audit_checksum).toBe(first.trace.audit_checksum);

    await expect(
      service.executeRouting(
        { tenantId: "tenant-alpha", idempotencyKey: "idem-001" },
        { prompt: "Different prompt payload", routingProfile: "lowest_cost" }
      )
    ).rejects.toThrow(IdempotencyConflictError);
  });

  test("enforces 401 missing tenant, 403 cross-tenant IDOR, and tenant-isolated trace queries", async () => {
    const service = new R38UnifiedAiRouterService();

    await expect(service.executeRouting({ tenantId: "" }, { prompt: "Hello" })).rejects.toThrow(
      TenantUnauthorizedError
    );

    await expect(
      service.executeRouting(
        { tenantId: "tenant-a" },
        { tenantId: "tenant-b", prompt: "Cross-tenant attempt" }
      )
    ).rejects.toThrow(TenantForbiddenError);

    await service.executeRouting({ tenantId: "tenant-a" }, { prompt: "Tenant A task" });
    await service.executeRouting({ tenantId: "tenant-b" }, { prompt: "Tenant B task" });

    const tracesA = service.listTenantTraces("tenant-a");
    expect(tracesA.entity).toBe(R22_F10_ENTITY_NAME);
    expect(tracesA.traces).toHaveLength(1);
    expect(tracesA.traces[0]?.tenant_id).toBe("tenant-a");

    expect(() => service.listTenantTraces("tenant-a", "tenant-b")).toThrow(TenantForbiddenError);
    expect(() => service.listTenantTraces(undefined)).toThrow(TenantUnauthorizedError);
  });

  test("enforces OpenMLS ciphersuite allowlist and rejects downgrade attempts with 403", async () => {
    const service = new R38UnifiedAiRouterService();

    const ok = await service.executeRouting(
      { tenantId: "tenant-sec", openMlsCiphersuite: OPENMLS_ALLOWED_CIPHERSUITES[1] },
      { prompt: "Verify secure channel" }
    );
    expect(ok.openMlsCiphersuite).toBe(OPENMLS_ALLOWED_CIPHERSUITES[1]);

    await expect(
      service.executeRouting(
        { tenantId: "tenant-sec", openMlsCiphersuite: "TLS_RSA_WITH_RC4_128_SHA" },
        { prompt: "Attempt downgrade" }
      )
    ).rejects.toThrow(OpenMlsDowngradeError);
  });

  test("enforces ReBAC allow/deny (403) and degraded fallback on ReBAC timeout", async () => {
    const deniedService = new R38UnifiedAiRouterService({
      adapter: new R38ThinAdapter({
        rebacAuthorizer: { checkPermission: async () => "deny" },
      }),
    });
    await expect(
      deniedService.executeRouting({ tenantId: "tenant-rbac" }, { prompt: "Restricted call" })
    ).rejects.toThrow(RebacPermissionDeniedError);

    const timeoutService = new R38UnifiedAiRouterService({
      adapter: new R38ThinAdapter({
        rebacTimeoutMs: 25,
        rebacAuthorizer: {
          checkPermission: async () =>
            new Promise((resolve) => {
              setTimeout(() => {
                resolve("allow");
              }, 200);
            }),
        },
      }),
    });
    const degraded = await timeoutService.executeRouting(
      { tenantId: "tenant-rbac" },
      { prompt: "Fallback when ReBAC times out" }
    );
    expect(degraded.rebacStatus).toBe("degraded_fallback");
  });

  test("executes upstream R38 when healthy and triggers <500ms SES-2 deterministic local fallback on error or timeout", async () => {
    const healthyService = new R38UnifiedAiRouterService({
      adapter: new R38ThinAdapter({
        upstreamRouter: {
          route: async () => ({ selectedModelId: "r38-frontier-max-v1", upstreamLatencyMs: 5 }),
        },
      }),
    });
    const upstreamResult = await healthyService.executeRouting(
      { tenantId: "tenant-up" },
      { prompt: "Use upstream choice" }
    );
    expect(upstreamResult.executionMode).toBe("upstream_r38");
    expect(upstreamResult.selectedModel.modelId).toBe("r38-frontier-max-v1");

    const slowService = new R38UnifiedAiRouterService({
      adapter: new R38ThinAdapter({
        fallbackTimeoutMs: 40,
        upstreamRouter: {
          route: async () =>
            new Promise((resolve) => {
              setTimeout(() => {
                resolve({ selectedModelId: "r38-frontier-max-v1" });
              }, 300);
            }),
        },
      }),
    });
    const startedAt = performance.now();
    const fallbackResult = await slowService.executeRouting(
      { tenantId: "tenant-up" },
      { prompt: "Fallback fast when upstream stalls", routingProfile: "lowest_cost" }
    );
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(500);
    expect(fallbackResult.executionMode).toBe("local_fallback");
    expect(fallbackResult.trace.status).toBe("FALLBACK_LOCAL");
    expect(fallbackResult.selectedModel.modelId).toBe("r38-nano-fast-v1");
    expect(fallbackResult.fallbackReason).toContain("Timeout");

    const invalidUpstreamService = new R38UnifiedAiRouterService({
      adapter: new R38ThinAdapter({
        upstreamRouter: {
          route: async () => ({ selectedModelId: "r38-legacy-dominated-v1" }),
        },
      }),
    });
    const invalidFallback = await invalidUpstreamService.executeRouting(
      { tenantId: "tenant-up" },
      { prompt: "Reject dominated upstream choice", routingProfile: "balanced" }
    );
    expect(invalidFallback.executionMode).toBe("local_fallback");
    expect(invalidFallback.selectedModel.modelId).toBe("r38-balanced-pro-v1");
  });
});
