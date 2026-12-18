import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  FEATURE_ID,
  STORAGE_MODEL,
  autonomousDomainAgentV2Service,
} from "../../../../../../../ai/autonomous-v2/index";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/self-optimizing-autonomous-domain-agent-v2";

function makeHeaders(tenantId: string, actorId: string, roles = "operator"): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

describe("R22-F35 Self-Optimizing Autonomous Domain Agent v2 Route", () => {
  beforeEach(() => {
    autonomousDomainAgentV2Service.reset();
  });

  test("returns 401 when required actor authentication headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-id": "only-actor" },
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "Missing tenant",
        }),
      })
    );
    expect(postRes.status).toBe(401);

    const delRes = DELETE(new Request(`${BASE_URL}?runId=run-f35-00000001`, { method: "DELETE" }));
    expect(delRes.status).toBe(401);
  });

  test("blocks cross-tenant IDOR access with 403 across GET, POST, and DELETE", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-101",
          proposedPrompt: "Streamline onboarding questions.",
          impactScore: 0.35,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      result: { runId: string };
    };

    const idorGet = GET(
      new Request(`${BASE_URL}?runId=${created.result.runId}`, {
        method: "GET",
        headers: makeHeaders("tenant-b", "actor-b"),
      })
    );
    expect(idorGet.status).toBe(403);

    const idorEval = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-b", "actor-b"),
        body: JSON.stringify({
          action: "evaluate_reward",
          runId: created.result.runId,
          completionRateDelta: 0.1,
          dropoffReduction: 0.1,
          sentimentLift: 0.1,
          sampleSize: 100,
        }),
      })
    );
    expect(idorEval.status).toBe(403);

    const idorDelete = DELETE(
      new Request(`${BASE_URL}?runId=${created.result.runId}`, {
        method: "DELETE",
        headers: makeHeaders("tenant-b", "actor-b"),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 on Zod schema validation errors, malformed JSON, and missing DELETE runId", async () => {
    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: "{invalid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badActionRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-1",
          proposedPrompt: "Valid prompt",
          impactScore: 1.5,
        }),
      })
    );
    expect(badActionRes.status).toBe(400);

    const missingRunIdRes = DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: makeHeaders("tenant-a", "actor-a"),
      })
    );
    expect(missingRunIdRes.status).toBe(400);
  });

  test("executes full autonomous lifecycle: start_run, evaluate_reward, rollback_run, GET metrics, and DELETE cancel", async () => {
    const start1 = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-csat",
          proposedPrompt: "Use concise 3-point rating scale for mobile respondents.",
          impactScore: 0.4,
        }),
      })
    );
    expect(start1.status).toBe(201);
    const run1Payload = (await start1.json()) as {
      result: { runId: string; policyVersion: string; traceHash: string };
      event: { type: string };
    };
    expect(run1Payload.event.type).toBe(CLOUDEVENT_TYPE);
    expect(run1Payload.result.policyVersion).toBe("v1.0.1");
    expect(run1Payload.result.traceHash).toMatch(/^[0-9a-f]{8}$/);

    const eval1 = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "evaluate_reward",
          runId: run1Payload.result.runId,
          completionRateDelta: 0.12,
          dropoffReduction: 0.1,
          sentimentLift: 0.06,
          sampleSize: 500,
        }),
      })
    );
    expect(eval1.status).toBe(200);

    const start2 = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-csat",
          proposedPrompt: "Experimental long-form diagnostic prompt.",
          impactScore: 0.5,
        }),
      })
    );
    expect(start2.status).toBe(201);
    const run2Payload = (await start2.json()) as {
      result: { runId: string; policyVersion: string };
    };
    expect(run2Payload.result.policyVersion).toBe("v1.0.2");

    const rollbackRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "rollback_run",
          runId: run2Payload.result.runId,
          reason: "Reverting experimental prompt regression",
        }),
      })
    );
    expect(rollbackRes.status).toBe(200);
    const rolledBack = (await rollbackRes.json()) as {
      result: { status: string; policyVersion: string };
    };
    expect(rolledBack.result.status).toBe("rolled_back");
    expect(rolledBack.result.policyVersion).toBe("v1.0.1");

    const listRes = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: makeHeaders("tenant-a", "actor-a"),
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as {
      featureId: string;
      storageModel: string;
      activePolicyVersion: string;
      lastKnownGoodVersion: string;
      rewardMetrics: { promotedRuns: number; rolledBackRuns: number };
      runs: readonly unknown[];
    };
    expect(listed.featureId).toBe(FEATURE_ID);
    expect(listed.storageModel).toBe(STORAGE_MODEL);
    expect(listed.activePolicyVersion).toBe("v1.0.1");
    expect(listed.lastKnownGoodVersion).toBe("v1.0.1");
    expect(listed.rewardMetrics.promotedRuns).toBe(1);
    expect(listed.rewardMetrics.rolledBackRuns).toBe(1);
    expect(listed.runs).toHaveLength(2);

    const deleteRes = DELETE(
      new Request(`${BASE_URL}?runId=${run2Payload.result.runId}`, {
        method: "DELETE",
        headers: makeHeaders("tenant-a", "actor-a"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const cancelled = (await deleteRes.json()) as {
      result: { status: string; cancelledAt: string | null };
    };
    expect(cancelled.result.status).toBe("cancelled");
    expect(cancelled.result.cancelledAt).not.toBeNull();
  });

  test("handles SES-2 degraded fallback drill by freezing mutations and returning advisory diagnostics", async () => {
    const enableDegraded = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "Chaos drill: reward pipeline degraded",
        }),
      })
    );
    expect(enableDegraded.status).toBe(200);

    const advisoryRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-drill",
          proposedPrompt: "Adjust question order for mobile users.",
          impactScore: 0.25,
        }),
      })
    );
    expect(advisoryRes.status).toBe(201);
    const advisoryBody = (await advisoryRes.json()) as {
      result: {
        status: string;
        policyVersion: string;
        mutationsUsed: number;
        advisory: { mode: string; frozenMutations: boolean } | null;
      };
    };

    expect(advisoryBody.result.status).toBe("degraded_advisory");
    expect(advisoryBody.result.policyVersion).toBe("v1.0.0");
    expect(advisoryBody.result.mutationsUsed).toBe(0);
    expect(advisoryBody.result.advisory?.mode).toBe("degraded_advisory");
    expect(advisoryBody.result.advisory?.frozenMutations).toBe(true);
  });

  test("blocks DLP/PII prompts with 400 and gates high-impact runs behind HITL approval", async () => {
    const dlpRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-dlp",
          proposedPrompt: "Email support@acme.test with respondent SSN 123-45-6789.",
          impactScore: 0.2,
        }),
      })
    );
    expect(dlpRes.status).toBe(400);

    const hitlRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "start_run",
          surveyId: "survey-hitl",
          proposedPrompt: "Rewrite full enterprise survey flow.",
          impactScore: 0.9,
          hitlApprovalThreshold: 0.7,
          humanApproved: false,
        }),
      })
    );
    expect(hitlRes.status).toBe(201);
    const hitlBody = (await hitlRes.json()) as {
      result: { status: string; guardrails: { requiresHumanApproval: boolean } };
    };
    expect(hitlBody.result.status).toBe("awaiting_approval");
    expect(hitlBody.result.guardrails.requiresHumanApproval).toBe(true);
  });
});
