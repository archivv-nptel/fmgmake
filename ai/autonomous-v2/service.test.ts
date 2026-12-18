import { beforeEach, describe, expect, it } from "vitest";
import {
  AutonomousAgentError,
  AutonomousDomainAgentV2Service,
  CLOUDEVENT_TYPE,
  FEATURE_ID,
  STORAGE_MODEL,
  computeFnv1aHash,
  computeRunTraceHash,
} from "./index";
import type { ActorContext } from "./index";

const TENANT_A_ACTOR: ActorContext = {
  actorId: "actor-alpha",
  tenantId: "tenant-alpha",
  roles: ["operator"],
};

const TENANT_B_ACTOR: ActorContext = {
  actorId: "actor-beta",
  tenantId: "tenant-beta",
  roles: ["admin"],
};

describe("AutonomousDomainAgentV2Service (R22-F35)", () => {
  let service: AutonomousDomainAgentV2Service;

  beforeEach(() => {
    service = new AutonomousDomainAgentV2Service();
  });

  it("produces deterministic pure-TS FNV-1a trace hashes independent of object key order", () => {
    const directHash = computeFnv1aHash("meridian-r22-f35");
    expect(directHash).toMatch(/^[0-9a-f]{8}$/);
    expect(computeFnv1aHash("meridian-r22-f35")).toBe(directHash);

    const hashA = computeRunTraceHash({ b: 2, a: "survey-1", nested: { z: true, y: 1 } });
    const hashB = computeRunTraceHash({ nested: { y: 1, z: true }, a: "survey-1", b: 2 });
    expect(hashA).toBe(hashB);
  });

  it("scores closed-loop rewards and promotes active policy to last known good", () => {
    const started = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-nps-01",
      proposedPrompt: "Shorten demographic intro to improve completion velocity.",
      impactScore: 0.45,
      mutationsRequested: 2,
    });

    expect(started.result.storageModel).toBe(STORAGE_MODEL);
    expect(started.result.status).toBe("running");
    expect(started.result.policyVersion).toBe("v1.0.1");
    expect(started.event.type).toBe(CLOUDEVENT_TYPE);

    const evaluated = service.evaluateReward(TENANT_A_ACTOR, {
      runId: started.result.runId,
      completionRateDelta: 0.14,
      dropoffReduction: 0.12,
      sentimentLift: 0.08,
      sampleSize: 420,
    });

    expect(evaluated.result.status).toBe("completed");
    expect(evaluated.result.reward?.decision).toBe("promote");
    expect(evaluated.result.reward?.compositeScore).toBeGreaterThanOrEqual(0.05);
    expect(evaluated.result.lastKnownGoodVersion).toBe("v1.0.1");

    const listed = service.listRuns(TENANT_A_ACTOR);
    expect(listed.featureId).toBe(FEATURE_ID);
    expect(listed.lastKnownGoodVersion).toBe("v1.0.1");
    expect(listed.rewardMetrics.promotedRuns).toBe(1);
  });

  it("enforces DLP/PII blocking, max mutation budget, and HITL approval threshold guardrails", () => {
    expect(() =>
      service.startRun(TENANT_A_ACTOR, {
        surveyId: "survey-dlp",
        proposedPrompt: "Contact jane.doe@example.com or 123-45-6789 for follow-up.",
        impactScore: 0.2,
      })
    ).toThrow(AutonomousAgentError);

    expect(() =>
      service.startRun(TENANT_A_ACTOR, {
        surveyId: "survey-budget",
        proposedPrompt: "Rewrite question 4 for readability.",
        impactScore: 0.3,
        mutationsRequested: 8,
        maxMutationBudget: 5,
      })
    ).toThrow(AutonomousAgentError);

    const hitlGated = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-hitl",
      proposedPrompt: "Restructure all branching logic for enterprise onboarding survey.",
      impactScore: 0.85,
      hitlApprovalThreshold: 0.7,
      humanApproved: false,
    });

    expect(hitlGated.result.status).toBe("awaiting_approval");
    expect(hitlGated.result.guardrails.requiresHumanApproval).toBe(true);
    expect(hitlGated.result.policyVersion).toBe("v1.0.0");

    const hitlApproved = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-hitl",
      proposedPrompt: "Restructure all branching logic for enterprise onboarding survey.",
      impactScore: 0.85,
      hitlApprovalThreshold: 0.7,
      humanApproved: true,
    });

    expect(hitlApproved.result.status).toBe("running");
    expect(hitlApproved.result.policyVersion).toBe("v1.0.1");
  });

  it("rolls back active policy to the last known good version on regression", () => {
    const goodRun = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-rb",
      proposedPrompt: "Simplify Likert scale labels.",
      impactScore: 0.3,
    });
    service.evaluateReward(TENANT_A_ACTOR, {
      runId: goodRun.result.runId,
      completionRateDelta: 0.15,
      dropoffReduction: 0.1,
      sentimentLift: 0.05,
      sampleSize: 300,
    });

    const badRun = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-rb",
      proposedPrompt: "Add five mandatory open-ended questions at step one.",
      impactScore: 0.4,
    });
    expect(badRun.result.policyVersion).toBe("v1.0.2");

    const evaluatedBad = service.evaluateReward(TENANT_A_ACTOR, {
      runId: badRun.result.runId,
      completionRateDelta: -0.18,
      dropoffReduction: -0.1,
      sentimentLift: -0.05,
      sampleSize: 250,
    });
    expect(evaluatedBad.result.reward?.decision).toBe("rollback_recommended");

    const rolledBack = service.rollbackRun(TENANT_A_ACTOR, {
      runId: badRun.result.runId,
      reason: "Negative completion delta detected",
    });
    expect(rolledBack.result.status).toBe("rolled_back");
    expect(rolledBack.result.policyVersion).toBe("v1.0.1");

    const listed = service.listRuns(TENANT_A_ACTOR);
    expect(listed.activePolicyVersion).toBe("v1.0.1");
    expect(listed.rewardMetrics.rolledBackRuns).toBe(1);
  });

  it("freezes autonomous mutations and emits read-only advisory diagnostics in SES-2 degraded mode", () => {
    const degraded = service.setDegradedMode(TENANT_A_ACTOR, {
      enabled: true,
      reason: "Upstream telemetry latency spike",
    });
    expect(degraded.result.degradedMode).toBe(true);
    expect(degraded.result.degradedReason).toBe("Upstream telemetry latency spike");

    const advisoryRun = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-degraded",
      proposedPrompt: "Reorder NPS follow-up prompt.",
      impactScore: 0.25,
    });

    expect(advisoryRun.result.status).toBe("degraded_advisory");
    expect(advisoryRun.result.mutationsUsed).toBe(0);
    expect(advisoryRun.result.policyVersion).toBe("v1.0.0");
    expect(advisoryRun.result.advisory?.frozenMutations).toBe(true);
    expect(advisoryRun.result.advisory?.recommendations.length).toBeGreaterThan(0);
  });

  it("enforces SES-1 ReBAC tenant isolation against cross-tenant IDOR", () => {
    const started = service.startRun(TENANT_A_ACTOR, {
      surveyId: "survey-iso",
      proposedPrompt: "Clarify question 2 wording.",
      impactScore: 0.2,
    });

    expect(() => service.listRuns(TENANT_B_ACTOR, { runId: started.result.runId })).toThrow(
      AutonomousAgentError
    );
    expect(() =>
      service.evaluateReward(TENANT_B_ACTOR, {
        runId: started.result.runId,
        completionRateDelta: 0.1,
        dropoffReduction: 0.1,
        sentimentLift: 0.1,
        sampleSize: 100,
      })
    ).toThrow(AutonomousAgentError);
    expect(() =>
      service.rollbackRun(TENANT_B_ACTOR, {
        runId: started.result.runId,
        reason: "Unauthorized rollback attempt",
      })
    ).toThrow(AutonomousAgentError);
    expect(() => service.cancelRun(TENANT_B_ACTOR, started.result.runId)).toThrow(AutonomousAgentError);
  });
});
