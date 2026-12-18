import { describe, expect, test } from "vitest";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/autonomous-natural-language-ai-execution";

function makePostRequest(payload: Record<string, unknown>): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("R22-F80 API route (/api/v2/fmgmake/autonomous-natural-language-ai-execution)", () => {
  test("POST plan_nl_execution creates a pending_hitl plan and GET lists plans and ReBAC audit log", async () => {
    const tenantId = "route-tenant-plan";
    const postResponse = await POST(
      makePostRequest({
        action: "plan_nl_execution",
        tenantId,
        actorId: "planner-1",
        prompt: "Import Qualtrics QSF and localize survey to German for production launch",
        targetEnvironment: "production",
        targetLocales: ["de-DE"],
        guardrails: {
          authzedRebacStrict: true,
          piiScrubVerbatims: true,
          surveyFrequencyDays: 30,
          cohortSize: 10,
        },
      })
    );

    expect(postResponse.status).toBe(201);
    const createdBody = (await postResponse.json()) as {
      ok: boolean;
      plan: { executionId: string; status: string; requiresHitl: boolean };
    };
    expect(createdBody.ok).toBe(true);
    expect(createdBody.plan.status).toBe("pending_hitl");
    expect(createdBody.plan.requiresHitl).toBe(true);

    const getResponse = await GET(new Request(`${BASE_URL}?tenantId=${tenantId}`));
    expect(getResponse.status).toBe(200);
    const getBody = (await getResponse.json()) as {
      ok: boolean;
      plans: Array<{ executionId: string }>;
      auditLog: Array<{ action: string }>;
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.plans.some((plan) => plan.executionId === createdBody.plan.executionId)).toBe(true);
    expect(getBody.auditLog.some((entry) => entry.action === "plan_created")).toBe(true);
  });

  test("POST approve_hitl transitions pending_hitl execution to executed", async () => {
    const tenantId = "route-tenant-hitl";
    const planRes = await POST(
      makePostRequest({
        action: "plan_nl_execution",
        tenantId,
        actorId: "author-2",
        prompt: "Publish customer satisfaction survey to production",
        targetEnvironment: "production",
      })
    );
    const planBody = (await planRes.json()) as { plan: { executionId: string } };

    const approveRes = await POST(
      makePostRequest({
        action: "approve_hitl",
        tenantId,
        executionId: planBody.plan.executionId,
        approverId: "reviewer-9",
        decisionNote: "Approved after QA",
      })
    );

    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      ok: boolean;
      plan: { status: string; hitlApprovedBy: string; currentVersion: number };
    };
    expect(approveBody.ok).toBe(true);
    expect(approveBody.plan.status).toBe("executed");
    expect(approveBody.plan.hitlApprovedBy).toBe("reviewer-9");
    expect(approveBody.plan.currentVersion).toBe(2);
  });

  test("POST pause_execution and rollback_execution update versioned snapshot hashes", async () => {
    const tenantId = "route-tenant-ops";
    const planRes = await POST(
      makePostRequest({
        action: "plan_nl_execution",
        tenantId,
        actorId: "ops-1",
        prompt: "Compile and synthesize verbatim themes in staging",
        targetEnvironment: "staging",
      })
    );
    const planBody = (await planRes.json()) as {
      plan: { executionId: string; currentSnapshotHash: string };
    };

    const pauseRes = await POST(
      makePostRequest({
        action: "pause_execution",
        tenantId,
        executionId: planBody.plan.executionId,
        actorId: "ops-1",
        reason: "Temporary hold",
      })
    );
    expect(pauseRes.status).toBe(200);
    const pauseBody = (await pauseRes.json()) as {
      plan: { status: string; currentSnapshotHash: string };
    };
    expect(pauseBody.plan.status).toBe("paused");
    expect(pauseBody.plan.currentSnapshotHash).not.toBe(planBody.plan.currentSnapshotHash);

    const rollbackRes = await POST(
      makePostRequest({
        action: "rollback_execution",
        tenantId,
        executionId: planBody.plan.executionId,
        actorId: "ops-lead",
        targetVersion: 1,
      })
    );
    expect(rollbackRes.status).toBe(200);
    const rollbackBody = (await rollbackRes.json()) as {
      plan: { status: string; currentVersion: number; snapshots: unknown[] };
    };
    expect(rollbackBody.plan.status).toBe("rolled_back");
    expect(rollbackBody.plan.currentVersion).toBe(3);
    expect(rollbackBody.plan.snapshots).toHaveLength(3);
  });

  test("POST plan_nl_execution rejects R38 guardrail violations with 422", async () => {
    const res = await POST(
      makePostRequest({
        action: "plan_nl_execution",
        tenantId: "route-tenant-r38",
        actorId: "actor-r38",
        prompt: "Synthesize verbatim themes",
        guardrails: {
          surveyFrequencyDays: 10,
          cohortSize: 4,
        },
      })
    );

    expect(res.status).toBe(422);
    const body = (await res.json()) as { ok: boolean; code: string; error: string };
    expect(body.ok).toBe(false);
    expect(body.code).toBe("GUARDRAIL_VIOLATION");
    expect(body.error).toContain("k>=5");
  });

  test("enforces strict tenant isolation on GET and POST mutations", async () => {
    const planRes = await POST(
      makePostRequest({
        action: "plan_nl_execution",
        tenantId: "route-tenant-iso-a",
        actorId: "actor-a",
        prompt: "Import QSF survey for production",
        targetEnvironment: "production",
      })
    );
    const planBody = (await planRes.json()) as { plan: { executionId: string } };

    const crossGet = await GET(
      new Request(`${BASE_URL}?tenantId=route-tenant-iso-b&executionId=${planBody.plan.executionId}`)
    );
    expect(crossGet.status).toBe(404);

    const crossApprove = await POST(
      makePostRequest({
        action: "approve_hitl",
        tenantId: "route-tenant-iso-b",
        executionId: planBody.plan.executionId,
        approverId: "intruder",
      })
    );
    expect(crossApprove.status).toBe(404);
  });

  test("returns 400 when tenantId is missing on GET or POST action is unsupported", async () => {
    const missingTenant = await GET(new Request(BASE_URL));
    expect(missingTenant.status).toBe(400);

    const badAction = await POST(
      makePostRequest({
        action: "unknown_action",
        tenantId: "route-tenant-bad",
      })
    );
    expect(badAction.status).toBe(400);
    const body = (await badAction.json()) as { ok: boolean; code: string };
    expect(body.ok).toBe(false);
    expect(body.code).toBe("VALIDATION_ERROR");
  });
});
