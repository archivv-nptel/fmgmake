import { describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  FEATURE_ID,
  RouterServiceError,
  STORAGE_MODEL,
  computeFnv1aDigest,
  createUnifiedAiRouterService,
  rankModelRoutes,
  scanAndRedactPrompt,
} from "./index";

describe("UnifiedAiRouterService (R22-F10)", () => {
  test("selects optimal model route via Pareto cost-latency-quality scoring", () => {
    const service = createUnifiedAiRouterService();

    const costTrace = service.routePrompt("actor-1", "tenant-a", {
      prompt: "Summarize deployment checklist",
      priority: "cost",
      estimatedTokens: 200,
    });
    const balancedTrace = service.routePrompt("actor-1", "tenant-a", {
      prompt: "Draft architecture RFC",
      priority: "balanced",
      estimatedTokens: 300,
    });
    const qualityTrace = service.routePrompt("actor-1", "tenant-a", {
      prompt: "Prove formal consensus invariant",
      priority: "quality",
      estimatedTokens: 500,
    });

    expect(costTrace.selectedRoute).toBe("local_fast");
    expect(balancedTrace.selectedRoute).toBe("balanced_cloud");
    expect(qualityTrace.selectedRoute).toBe("frontier_reasoning");
    expect(qualityTrace.paretoRanking).toHaveLength(3);
    expect(qualityTrace.storageModel).toBe(STORAGE_MODEL);
    expect(qualityTrace.featureId).toBe(FEATURE_ID);
    expect(qualityTrace.contractId).toBe(CONTRACT_ID);
    expect(qualityTrace.cloudEvent.type).toBe(CLOUDEVENT_TYPE);
  });

  test("scans and redacts API keys, emails, SSNs, and credit cards with deterministic FNV-1a digest", () => {
    const service = createUnifiedAiRouterService();
    const sensitivePrompt =
      "Key sk-liveSecretToken123456 email alice@example.com ssn 123-45-6789 card 4111-2222-3333-4444";

    const traceOne = service.routePrompt("actor-1", "tenant-dlp", {
      prompt: sensitivePrompt,
      estimatedTokens: 120,
    });
    const traceTwo = service.routePrompt("actor-1", "tenant-dlp", {
      prompt: sensitivePrompt,
      estimatedTokens: 120,
    });

    expect(traceOne.dlpFindings).toHaveLength(4);
    expect(traceOne.dlpBlocked).toBe(false);
    expect(traceOne.sanitizedPrompt).toContain("[REDACTED_API_KEY]");
    expect(traceOne.sanitizedPrompt).toContain("[REDACTED_EMAIL]");
    expect(traceOne.sanitizedPrompt).toContain("[REDACTED_SSN]");
    expect(traceOne.sanitizedPrompt).toContain("[REDACTED_CREDIT_CARD]");
    expect(traceOne.sanitizedPrompt).not.toContain("alice@example.com");
    expect(traceOne.traceDigest).toMatch(/^fnv1a-[0-9a-f]{8}$/);
    expect(traceOne.traceDigest).toBe(traceTwo.traceDigest);
    expect(computeFnv1aDigest("meridian")).toBe(computeFnv1aDigest("meridian"));
  });

  test("blocks prompts when DLP policy is set to block while redacting stored trace text", () => {
    const service = createUnifiedAiRouterService();
    service.updatePolicy("tenant-block", { dlpAction: "block" });

    const trace = service.routePrompt("actor-2", "tenant-block", {
      prompt: "Send invoice to bob@corp.example with SSN 987-65-4321",
      estimatedTokens: 80,
    });

    const summary = service.getSummary("tenant-block");
    expect(trace.dlpBlocked).toBe(true);
    expect(trace.dlpFindings).toHaveLength(2);
    expect(trace.sanitizedPrompt).not.toContain("987-65-4321");
    expect(summary.metrics.totalDlpBlocked).toBe(1);
    expect(summary.metrics.totalDlpFindings).toBe(2);
  });

  test("enforces per-tenant token budget ceilings without leaking across tenants", () => {
    const service = createUnifiedAiRouterService();
    service.updatePolicy("tenant-budget", { tokenBudgetCeiling: 500 });

    service.routePrompt("actor-1", "tenant-budget", {
      prompt: "First request",
      estimatedTokens: 350,
    });

    expect(() =>
      service.routePrompt("actor-1", "tenant-budget", {
        prompt: "Over-budget request",
        estimatedTokens: 200,
      })
    ).toThrow(RouterServiceError);

    const otherTenantTrace = service.routePrompt("actor-2", "tenant-other", {
      prompt: "Unaffected tenant request",
      estimatedTokens: 400,
    });
    expect(otherTenantTrace.tenantId).toBe("tenant-other");
    expect(service.getSummary("tenant-budget").metrics.remainingTokenBudget).toBe(150);
  });

  test("enforces SES-2 degraded fallback mode strictly to local zero-egress model", () => {
    const service = createUnifiedAiRouterService();
    service.setDegradedMode("tenant-degraded", true);

    const trace = service.routePrompt("actor-1", "tenant-degraded", {
      prompt: "Run deep reasoning synthesis",
      priority: "quality",
      estimatedTokens: 250,
    });

    const ranking = rankModelRoutes({ costWeight: 0.1, latencyWeight: 0.1, qualityWeight: 0.8 }, true);
    expect(ranking).toHaveLength(1);
    expect(trace.degradedMode).toBe(true);
    expect(trace.selectedRoute).toBe("local_fast");
    expect(trace.egressMode).toBe("zero_egress_local");
    expect(service.getSummary("tenant-degraded").metrics.degradedRoutesCount).toBe(1);
  });

  test("deletes only tenant-owned traces and supports allow-mode DLP scanning", () => {
    const service = createUnifiedAiRouterService();
    const traceA = service.routePrompt("actor-1", "tenant-x", {
      prompt: "Trace A",
      estimatedTokens: 50,
    });
    const traceB = service.routePrompt("actor-2", "tenant-y", {
      prompt: "Trace B",
      estimatedTokens: 50,
    });

    const foreignDelete = service.deleteTrace("tenant-x", traceB.traceId);
    const ownedDelete = service.deleteTrace("tenant-x", traceA.traceId);
    const allowScan = scanAndRedactPrompt("ops@meridian.dev", ["email"], "allow");

    expect(foreignDelete.deleted).toBe(false);
    expect(ownedDelete.deleted).toBe(true);
    expect(service.getSummary("tenant-x").traces).toHaveLength(0);
    expect(service.getSummary("tenant-y").traces).toHaveLength(1);
    expect(allowScan.sanitizedPrompt).toBe("ops@meridian.dev");
    expect(allowScan.findings).toHaveLength(1);
  });
});
