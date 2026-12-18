import { describe, expect, test } from "vitest";
import { resetDefaultProgressiveProfilingStore } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.local/api/v2/fmgmake/zero-party-data-progressive-profiling";

const PLAN_QUESTIONS = [
  {
    questionId: "q_role",
    traitKey: "role",
    prompt: "What is your primary role?",
    inputType: "single_select",
    options: ["founder", "growth_lead", "operator"],
    priority: 1,
    consentPurpose: "personalize_workspace_templates",
    crmFieldMapping: "crm.contact.role",
  },
  {
    questionId: "q_goal",
    traitKey: "primary_goal",
    prompt: "What is your top 90-day goal?",
    inputType: "single_select",
    options: ["pipeline", "retention", "brand"],
    priority: 2,
    consentPurpose: "tailor_playbooks",
    crmFieldMapping: "crm.contact.goal",
  },
] as const;

describe("R22-F53 Progressive Profiling API Route", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    resetDefaultProgressiveProfilingStore();

    const getRes = await GET(new Request(`${BASE_URL}?action=list_plans`));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "configure_plan" }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("configures a profile plan via POST and lists it via GET", async () => {
    resetDefaultProgressiveProfilingStore();

    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "configure_plan",
          planId: "plan_main",
          name: "Main Onboarding Drip",
          questions: PLAN_QUESTIONS,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as {
      plan: { planId: string; maxQuestionsPerSession: number };
    };
    expect(createdPayload.plan.planId).toBe("plan_main");
    expect(createdPayload.plan.maxQuestionsPerSession).toBe(1);

    const listRes = await GET(
      new Request(`${BASE_URL}?action=list_plans`, {
        headers: { "x-tenant-id": "tenant_a" },
      })
    );
    expect(listRes.status).toBe(200);
    const listedPayload = (await listRes.json()) as {
      plans: { planId: string }[];
    };
    expect(listedPayload.plans.map((p) => p.planId)).toEqual(["plan_main"]);
  });

  test("enforces 1-question-per-session drip and advances across sessions after answer", async () => {
    resetDefaultProgressiveProfilingStore();

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "configure_plan",
          planId: "plan_drip",
          name: "Drip Plan",
          questions: PLAN_QUESTIONS,
        }),
      })
    );

    const firstQ = await GET(
      new Request(`${BASE_URL}?action=next_question&planId=plan_drip&userId=u_1&sessionId=s_1`, {
        headers: { "x-tenant-id": "tenant_a" },
      })
    );
    expect(firstQ.status).toBe(200);
    const firstBody = (await firstQ.json()) as {
      result: { reason: string; question: { questionId: string } | null };
    };
    expect(firstBody.result.reason).toBe("served");
    expect(firstBody.result.question?.questionId).toBe("q_role");

    const cappedQ = await GET(
      new Request(`${BASE_URL}?action=next_question&planId=plan_drip&userId=u_1&sessionId=s_1`, {
        headers: { "x-tenant-id": "tenant_a" },
      })
    );
    expect(cappedQ.status).toBe(200);
    const cappedBody = (await cappedQ.json()) as {
      result: { reason: string; question: null };
    };
    expect(cappedBody.result.reason).toBe("session_cap_reached");
    expect(cappedBody.result.question).toBeNull();

    const submitRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "submit_answer",
          planId: "plan_drip",
          userId: "u_1",
          sessionId: "s_1",
          questionId: "q_role",
          value: "founder",
          consentGranted: true,
        }),
      })
    );
    expect(submitRes.status).toBe(200);

    const nextSessionQ = await GET(
      new Request(`${BASE_URL}?action=next_question&planId=plan_drip&userId=u_1&sessionId=s_2`, {
        headers: { "x-tenant-id": "tenant_a" },
      })
    );
    expect(nextSessionQ.status).toBe(200);
    const nextSessionBody = (await nextSessionQ.json()) as {
      result: { question: { questionId: string } | null };
    };
    expect(nextSessionBody.result.question?.questionId).toBe("q_goal");
  });

  test("returns user profile with completion percentage and R26 CRM sync payload", async () => {
    resetDefaultProgressiveProfilingStore();

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "configure_plan",
          planId: "plan_profile",
          name: "Profile Plan",
          questions: PLAN_QUESTIONS,
        }),
      })
    );

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "submit_answer",
          planId: "plan_profile",
          userId: "u_2",
          sessionId: "s_1",
          questionId: "q_role",
          value: "growth_lead",
          consentGranted: true,
        }),
      })
    );

    const profileRes = await GET(
      new Request(`${BASE_URL}?action=profile&planId=plan_profile&userId=u_2`, {
        headers: { "x-tenant-id": "tenant_a" },
      })
    );
    expect(profileRes.status).toBe(200);
    const body = (await profileRes.json()) as {
      profile: {
        profileCompletionPercent: number;
        crmSyncPayload: {
          schemaVersion: string;
          eligibleForSyncCount: number;
        };
      };
    };
    expect(body.profile.profileCompletionPercent).toBe(50);
    expect(body.profile.crmSyncPayload.schemaVersion).toBe("r26.zero_party_trait_sync.v1");
    expect(body.profile.crmSyncPayload.eligibleForSyncCount).toBe(1);
  });

  test("returns 403 on cross-tenant plan access and mismatched body tenantId", async () => {
    resetDefaultProgressiveProfilingStore();

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_owner",
        },
        body: JSON.stringify({
          action: "configure_plan",
          planId: "plan_secret",
          name: "Secret Plan",
          questions: PLAN_QUESTIONS,
        }),
      })
    );

    const crossGet = await GET(
      new Request(`${BASE_URL}?action=profile&planId=plan_secret&userId=u_1`, {
        headers: { "x-tenant-id": "tenant_other" },
      })
    );
    expect(crossGet.status).toBe(403);

    const mismatchedPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_owner",
        },
        body: JSON.stringify({
          action: "next_question",
          tenantId: "tenant_other",
          planId: "plan_secret",
          userId: "u_1",
          sessionId: "s_1",
        }),
      })
    );
    expect(mismatchedPost.status).toBe(403);
  });

  test("returns 409 when submitting a duplicate answer for an already-resolved question", async () => {
    resetDefaultProgressiveProfilingStore();

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "configure_plan",
          planId: "plan_dup",
          name: "Duplicate Check",
          questions: PLAN_QUESTIONS,
        }),
      })
    );

    const firstSubmit = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "submit_answer",
          planId: "plan_dup",
          userId: "u_9",
          sessionId: "s_1",
          questionId: "q_role",
          skipped: true,
          optOut: true,
        }),
      })
    );
    expect(firstSubmit.status).toBe(200);

    const duplicateSubmit = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
        },
        body: JSON.stringify({
          action: "submit_answer",
          planId: "plan_dup",
          userId: "u_9",
          sessionId: "s_2",
          questionId: "q_role",
          value: "founder",
          consentGranted: true,
        }),
      })
    );
    expect(duplicateSubmit.status).toBe(409);
  });
});
