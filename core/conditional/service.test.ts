import { describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  CONTRACT_TIER,
  ConditionalBranchingService,
  ConditionalServiceError,
  FEATURE_ID,
  computeHiddenFieldSignature,
  computePolicyDigest,
} from "./index";
import type { ActorContext, BranchingDagDefinition } from "./index";

const ACTOR_TENANT_A: ActorContext = {
  actorId: "actor-alpha",
  tenantId: "tenant-a",
  roles: ["form:editor"],
};

const ACTOR_TENANT_B: ActorContext = {
  actorId: "actor-beta",
  tenantId: "tenant-b",
  roles: ["form:editor"],
};

function createSampleDag(
  dagId: string = "onboarding-dag",
  tenantId: string = "tenant-a"
): BranchingDagDefinition {
  return {
    dagId,
    tenantId,
    version: "1.0.0",
    entryNodeId: "q1",
    nodes: [
      { id: "q1", label: "Plan Tier", order: 0, defaultNextNodeId: "q2" },
      { id: "q2", label: "Standard Details", order: 1, defaultNextNodeId: "q4" },
      { id: "q3", label: "Enterprise Fast-Track", order: 2, defaultNextNodeId: "q4" },
      { id: "q4", label: "Completion", order: 3 },
    ],
    edges: [
      {
        id: "edge-enterprise",
        fromNodeId: "q1",
        toNodeId: "q3",
        priority: 1,
        predicates: [
          { field: "seats", operator: "gt", value: 50 },
          { field: "utm_campaign", operator: "eq", value: "ent-q4" },
          { field: "region", operator: "in", value: ["us", "eu"] },
          { field: "email", operator: "contains", value: "@corp." },
          { field: "status", operator: "neq", value: "blocked" },
          { field: "risk_score", operator: "lt", value: 30 },
        ],
      },
    ],
    hiddenFields: [
      { key: "utm_campaign", defaultValue: "organic", requiredSignature: true },
      { key: "referral_code", defaultValue: "direct", requiredSignature: false },
    ],
  };
}

describe("ConditionalBranchingService (R22-F05)", () => {
  test("rejects cyclic DAGs with 400 CYCLE_DETECTED and computes deterministic FNV-1a digest for valid DAGs", () => {
    const service = new ConditionalBranchingService();
    const cyclicDag: BranchingDagDefinition = {
      dagId: "cyclic-dag",
      tenantId: "tenant-a",
      version: "1.0.0",
      entryNodeId: "n1",
      nodes: [
        { id: "n1", label: "Start", order: 0 },
        { id: "n2", label: "Middle", order: 1 },
      ],
      edges: [
        {
          id: "e1",
          fromNodeId: "n1",
          toNodeId: "n2",
          priority: 1,
          predicates: [{ field: "go", operator: "eq", value: true }],
        },
        {
          id: "e2",
          fromNodeId: "n2",
          toNodeId: "n1",
          priority: 1,
          predicates: [{ field: "loop", operator: "eq", value: true }],
        },
      ],
      hiddenFields: [],
    };

    expect(() => service.registerDag(ACTOR_TENANT_A, cyclicDag)).toThrowError(ConditionalServiceError);

    try {
      service.registerDag(ACTOR_TENANT_A, cyclicDag);
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConditionalServiceError);
      if (error instanceof ConditionalServiceError) {
        expect(error.code).toBe("CYCLE_DETECTED");
        expect(error.statusCode).toBe(400);
        expect(error.details).toHaveLength(2);
      }
    }

    const validDag = createSampleDag();
    const firstDigest = computePolicyDigest(validDag);
    const secondDigest = computePolicyDigest(validDag);
    expect(firstDigest).toBe(secondDigest);
    expect(firstDigest.startsWith("fnv1a:")).toBe(true);
  });

  test("evaluates all 6 typed predicates against answers and signed hidden fields", () => {
    const service = new ConditionalBranchingService();
    const dag = createSampleDag();
    service.registerDag(ACTOR_TENANT_A, dag, "reg-1");

    const validSig = computeHiddenFieldSignature("tenant-a", "onboarding-dag", "utm_campaign", "ent-q4");

    const result = service.evaluateBranch(
      ACTOR_TENANT_A,
      {
        dagId: "onboarding-dag",
        currentNodeId: "q1",
        answers: {
          seats: 120,
          region: "eu",
          email: "lead@corp.example",
          status: "active",
          risk_score: 10,
        },
        hiddenFields: [{ key: "utm_campaign", value: "ent-q4", signature: validSig }],
      },
      "eval-key-1"
    );

    expect(result.nextNodeId).toBe("q3");
    expect(result.matchedEdgeId).toBe("edge-enterprise");
    expect(result.resolvedHiddenFields["utm_campaign"]).toBe("ent-q4");
    expect(result.resolvedHiddenFields["referral_code"]).toBe("direct");
    expect(result.degradedMode).toBe(false);
    expect(result.cloudEvent.type).toBe(CLOUDEVENT_TYPE);
    expect(result.cloudEvent.data.featureId).toBe(FEATURE_ID);
    expect(result.cloudEvent.data.contractTier).toBe(CONTRACT_TIER);
  });

  test("rejects tampered hidden-field signatures with 400 INVALID_SIGNATURE", () => {
    const service = new ConditionalBranchingService();
    service.registerDag(ACTOR_TENANT_A, createSampleDag(), "reg-sig");

    try {
      service.evaluateBranch(
        ACTOR_TENANT_A,
        {
          dagId: "onboarding-dag",
          currentNodeId: "q1",
          answers: { seats: 100 },
          hiddenFields: [
            {
              key: "utm_campaign",
              value: "ent-q4",
              signature: "fnv1a:tampered00000000",
            },
          ],
        },
        "eval-tampered"
      );
      expect.fail("Expected INVALID_SIGNATURE error");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConditionalServiceError);
      if (error instanceof ConditionalServiceError) {
        expect(error.code).toBe("INVALID_SIGNATURE");
        expect(error.statusCode).toBe(400);
      }
    }
  });

  test("enforces Idempotency-Key deduplication and tracks cached vs cold P99 latency within SLO", () => {
    const service = new ConditionalBranchingService();
    service.registerDag(ACTOR_TENANT_A, createSampleDag(), "reg-idem");

    const sig = computeHiddenFieldSignature("tenant-a", "onboarding-dag", "utm_campaign", "ent-q4");
    const input = {
      dagId: "onboarding-dag",
      currentNodeId: "q1",
      answers: {
        seats: 80,
        region: "us",
        email: "ops@corp.io",
        status: "ok",
        risk_score: 5,
      },
      hiddenFields: [{ key: "utm_campaign", value: "ent-q4", signature: sig }],
    };

    const coldResult = service.evaluateBranch(ACTOR_TENANT_A, input, "idem-1");
    const dedupResult = service.evaluateBranch(ACTOR_TENANT_A, input, "idem-1");
    const cachedResult = service.evaluateBranch(ACTOR_TENANT_A, input, "idem-2");

    expect(coldResult.cacheHit).toBe(false);
    expect(coldResult.deduplicated).toBe(false);
    expect(dedupResult.deduplicated).toBe(true);
    expect(dedupResult.nextNodeId).toBe("q3");
    expect(cachedResult.cacheHit).toBe(true);
    expect(cachedResult.deduplicated).toBe(false);

    const telemetry = service.getLatencyTelemetry();
    expect(telemetry.coldSampleCount).toBe(1);
    expect(telemetry.cachedSampleCount).toBe(1);
    expect(telemetry.sampleCount).toBe(2);
    expect(telemetry.withinSlo).toBe(true);
    expect(telemetry.cachedP99Ms).toBeLessThan(12);
    expect(telemetry.coldP99Ms).toBeLessThan(45);
  });

  test("enforces SES-1 ReBAC cross-tenant IDOR isolation with 403 FORBIDDEN", () => {
    const service = new ConditionalBranchingService();
    service.registerDag(ACTOR_TENANT_A, createSampleDag(), "reg-a");

    try {
      service.evaluateBranch(
        ACTOR_TENANT_B,
        {
          dagId: "onboarding-dag",
          currentNodeId: "q1",
          answers: {},
          hiddenFields: [],
        },
        "idor-eval"
      );
      expect.fail("Expected 403 FORBIDDEN on cross-tenant evaluate");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConditionalServiceError);
      if (error instanceof ConditionalServiceError) {
        expect(error.code).toBe("FORBIDDEN");
        expect(error.statusCode).toBe(403);
      }
    }

    try {
      service.deleteDag(ACTOR_TENANT_B, "onboarding-dag");
      expect.fail("Expected 403 FORBIDDEN on cross-tenant delete");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConditionalServiceError);
      if (error instanceof ConditionalServiceError) {
        expect(error.code).toBe("FORBIDDEN");
        expect(error.statusCode).toBe(403);
      }
    }

    const tenantBList = service.listDags(ACTOR_TENANT_B);
    expect(tenantBList.dags).toHaveLength(0);
  });

  test("activates SES-2 degraded fallback mode and follows linear question order without dynamic jumps", () => {
    const service = new ConditionalBranchingService();
    service.registerDag(ACTOR_TENANT_A, createSampleDag(), "reg-deg");

    const toggle = service.setDegradedMode(ACTOR_TENANT_A, true, "deg-on");
    expect(toggle.degradedMode).toBe(true);
    expect(toggle.deduplicated).toBe(false);

    const sig = computeHiddenFieldSignature("tenant-a", "onboarding-dag", "utm_campaign", "ent-q4");

    const result = service.evaluateBranch(
      ACTOR_TENANT_A,
      {
        dagId: "onboarding-dag",
        currentNodeId: "q1",
        answers: {
          seats: 200,
          region: "us",
          email: "vip@corp.io",
          status: "active",
          risk_score: 2,
        },
        hiddenFields: [{ key: "utm_campaign", value: "ent-q4", signature: sig }],
      },
      "eval-degraded"
    );

    expect(result.degradedMode).toBe(true);
    expect(result.matchedEdgeId).toBeNull();
    expect(result.nextNodeId).toBe("q2");
  });

  test("lists tenant DAGs and deletes an owned DAG cleanly", () => {
    const service = new ConditionalBranchingService();
    service.registerDag(ACTOR_TENANT_A, createSampleDag("dag-1"), "reg-d1");
    service.registerDag(ACTOR_TENANT_A, createSampleDag("dag-2"), "reg-d2");

    const beforeDelete = service.listDags(ACTOR_TENANT_A);
    expect(beforeDelete.dags).toHaveLength(2);

    const deleted = service.deleteDag(ACTOR_TENANT_A, "dag-1");
    expect(deleted.deleted).toBe(true);
    expect(deleted.dagId).toBe("dag-1");

    const afterDelete = service.listDags(ACTOR_TENANT_A);
    expect(afterDelete.dags).toHaveLength(1);
    expect(afterDelete.dags[0]?.definition.dagId).toBe("dag-2");
  });
});
