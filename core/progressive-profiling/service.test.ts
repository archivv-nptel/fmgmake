import { describe, expect, test } from "vitest";
import { ProgressiveProfilingError, createProgressiveProfilingStore, fnv1aHex } from "./index";
import type { ProfileQuestion } from "./index";

const ROLE_QUESTION: ProfileQuestion = {
  questionId: "q_role",
  traitKey: "role",
  prompt: "Which role best describes you?",
  inputType: "single_select",
  options: ["founder", "marketer", "engineer"],
  priority: 10,
  consentPurpose: "tailor_onboarding_experience",
  crmFieldMapping: "crm.contact.primary_role",
};

const SAMPLE_QUESTIONS: readonly ProfileQuestion[] = [
  {
    questionId: "q_budget",
    traitKey: "monthly_budget_tier",
    prompt: "What is your monthly marketing budget tier?",
    inputType: "single_select",
    options: ["starter", "growth", "enterprise"],
    priority: 20,
    consentPurpose: "personalize_pricing_recommendations",
    prerequisite: {
      traitKey: "role",
      operator: "equals",
      expectedValue: "founder",
    },
    crmFieldMapping: "crm.account.budget_tier",
  },
  ROLE_QUESTION,
  {
    questionId: "q_channels",
    traitKey: "preferred_channels",
    prompt: "Which acquisition channels do you focus on?",
    inputType: "multi_select",
    options: ["seo", "paid_social", "email", "events"],
    priority: 30,
    consentPurpose: "customize_campaign_playbooks",
  },
];

describe("ProgressiveProfilingStore (R22-F53)", () => {
  test("configures a priority-ordered plan and lists plans scoped to tenant", () => {
    const store = createProgressiveProfilingStore();
    const planA = store.configureProfilePlan({
      tenantId: "tenant_alpha",
      planId: "plan_onboarding",
      name: "Onboarding Drip",
      questions: SAMPLE_QUESTIONS,
      now: "2026-12-18T10:00:00.000Z",
    });

    store.configureProfilePlan({
      tenantId: "tenant_beta",
      planId: "plan_beta_only",
      name: "Beta Drip",
      questions: [ROLE_QUESTION],
      now: "2026-12-18T10:05:00.000Z",
    });

    expect(planA.questions.map((q) => q.questionId)).toEqual(["q_role", "q_budget", "q_channels"]);
    expect(planA.maxQuestionsPerSession).toBe(1);
    expect(planA.planHash).toMatch(/^[0-9a-f]{8}$/);
    expect(fnv1aHex("deterministic")).toBe(fnv1aHex("deterministic"));

    const alphaPlans = store.listPlans("tenant_alpha");
    expect(alphaPlans.map((p) => p.planId)).toEqual(["plan_onboarding"]);
  });

  test("enforces 1-question-per-session drip cap per authenticated userId", () => {
    const store = createProgressiveProfilingStore();
    store.configureProfilePlan({
      tenantId: "tenant_alpha",
      planId: "plan_drip",
      name: "Session Drip",
      questions: SAMPLE_QUESTIONS,
    });

    const first = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_drip",
      userId: "user_101",
      sessionId: "sess_1",
    });
    expect(first.reason).toBe("served");
    expect(first.question?.questionId).toBe("q_role");
    expect(first.sessionServedCount).toBe(1);

    const secondSameSession = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_drip",
      userId: "user_101",
      sessionId: "sess_1",
    });
    expect(secondSameSession.reason).toBe("session_cap_reached");
    expect(secondSameSession.question).toBeNull();
    expect(secondSameSession.sessionServedCount).toBe(1);
  });

  test("guarantees zero repeat questions across cookie clears (new sessionId) after answer or opt-out", () => {
    const store = createProgressiveProfilingStore();
    store.configureProfilePlan({
      tenantId: "tenant_alpha",
      planId: "plan_zero_repeat",
      name: "Zero Repeat",
      questions: SAMPLE_QUESTIONS,
    });

    const first = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_zero_repeat",
      userId: "user_202",
      sessionId: "sess_before_cookie_clear",
    });
    expect(first.question?.questionId).toBe("q_role");

    store.submitTraitAnswer({
      tenantId: "tenant_alpha",
      planId: "plan_zero_repeat",
      userId: "user_202",
      sessionId: "sess_before_cookie_clear",
      questionId: "q_role",
      value: "founder",
      consentGranted: true,
    });

    const secondAfterCookieClear = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_zero_repeat",
      userId: "user_202",
      sessionId: "sess_after_cookie_clear_1",
    });
    expect(secondAfterCookieClear.question?.questionId).toBe("q_budget");

    const skipResult = store.submitTraitAnswer({
      tenantId: "tenant_alpha",
      planId: "plan_zero_repeat",
      userId: "user_202",
      sessionId: "sess_after_cookie_clear_1",
      questionId: "q_budget",
      skipped: true,
      optOut: true,
    });
    expect(skipResult.status).toBe("skipped_opt_out");
    expect(skipResult.profileCompletionPercent).toBe(67);

    const thirdAfterCookieClear = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_zero_repeat",
      userId: "user_202",
      sessionId: "sess_after_cookie_clear_2",
    });
    expect(thirdAfterCookieClear.question?.questionId).toBe("q_channels");

    expect(() =>
      store.submitTraitAnswer({
        tenantId: "tenant_alpha",
        planId: "plan_zero_repeat",
        userId: "user_202",
        sessionId: "sess_after_cookie_clear_2",
        questionId: "q_budget",
        value: "growth",
        consentGranted: true,
      })
    ).toThrowError(ProgressiveProfilingError);
  });

  test("evaluates prerequisite trait conditions before serving dependent questions", () => {
    const store = createProgressiveProfilingStore();
    store.configureProfilePlan({
      tenantId: "tenant_alpha",
      planId: "plan_prereq",
      name: "Prerequisite Plan",
      questions: SAMPLE_QUESTIONS,
    });

    store.submitTraitAnswer({
      tenantId: "tenant_alpha",
      planId: "plan_prereq",
      userId: "user_303",
      sessionId: "sess_a",
      questionId: "q_role",
      value: "engineer",
      consentGranted: true,
    });

    const next = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_prereq",
      userId: "user_303",
      sessionId: "sess_b",
    });
    expect(next.question?.questionId).toBe("q_channels");

    store.submitTraitAnswer({
      tenantId: "tenant_alpha",
      planId: "plan_prereq",
      userId: "user_303",
      sessionId: "sess_b",
      questionId: "q_channels",
      value: ["seo", "email"],
      consentGranted: true,
    });

    const unmet = store.getNextQuestionForSession({
      tenantId: "tenant_alpha",
      planId: "plan_prereq",
      userId: "user_303",
      sessionId: "sess_c",
    });
    expect(unmet.reason).toBe("prerequisites_unmet");
    expect(unmet.question).toBeNull();
  });

  test("builds consent-tagged R26 CRM trait sync payload suppressing non-consented traits", () => {
    const store = createProgressiveProfilingStore();
    store.configureProfilePlan({
      tenantId: "tenant_alpha",
      planId: "plan_crm",
      name: "CRM Sync Plan",
      questions: SAMPLE_QUESTIONS,
    });

    store.submitTraitAnswer({
      tenantId: "tenant_alpha",
      planId: "plan_crm",
      userId: "user_404",
      sessionId: "sess_1",
      questionId: "q_role",
      value: "founder",
      consentGranted: true,
      capturedAt: "2026-12-18T11:00:00.000Z",
    });

    const nonConsented = store.submitTraitAnswer({
      tenantId: "tenant_alpha",
      planId: "plan_crm",
      userId: "user_404",
      sessionId: "sess_2",
      questionId: "q_budget",
      value: "growth",
      consentGranted: false,
      capturedAt: "2026-12-18T11:05:00.000Z",
    });

    expect(nonConsented.crmSyncPayload.schemaVersion).toBe("r26.zero_party_trait_sync.v1");
    expect(nonConsented.crmSyncPayload.eligibleForSyncCount).toBe(1);
    expect(nonConsented.crmSyncPayload.suppressedCount).toBe(1);
    expect(nonConsented.crmSyncPayload.traits).toEqual([
      {
        traitKey: "role",
        crmField: "crm.contact.primary_role",
        value: "founder",
        consentGranted: true,
        consentPurpose: "tailor_onboarding_experience",
        capturedAt: "2026-12-18T11:00:00.000Z",
      },
    ]);

    const profile = store.getUserProfile({
      tenantId: "tenant_alpha",
      planId: "plan_crm",
      userId: "user_404",
      now: "2026-12-18T11:10:00.000Z",
    });
    expect(profile.resolvedQuestions).toBe(2);
    expect(profile.totalQuestions).toBe(3);
    expect(profile.profileCompletionPercent).toBe(67);
    expect(profile.crmSyncPayload.eligibleForSyncCount).toBe(1);
  });

  test("enforces strict tenant isolation against cross-tenant reads and writes", () => {
    const store = createProgressiveProfilingStore();
    store.configureProfilePlan({
      tenantId: "tenant_owner",
      planId: "plan_private",
      name: "Private Plan",
      questions: SAMPLE_QUESTIONS,
    });

    expect(() =>
      store.getNextQuestionForSession({
        tenantId: "tenant_intruder",
        planId: "plan_private",
        userId: "user_1",
        sessionId: "sess_1",
      })
    ).toThrowError(/not authorized/i);

    expect(() =>
      store.getUserProfile({
        tenantId: "tenant_intruder",
        planId: "plan_private",
        userId: "user_1",
      })
    ).toThrowError(/not authorized/i);

    expect(() =>
      store.configureProfilePlan({
        tenantId: "tenant_intruder",
        planId: "plan_private",
        name: "Hijack Attempt",
        questions: SAMPLE_QUESTIONS,
      })
    ).toThrowError(/cannot overwrite/i);
  });
});
