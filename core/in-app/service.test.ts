import { describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  FEATURE_ID,
  MicroSurveyServiceError,
  SLA_P95_BUDGET_MS,
  STATIC_FALLBACK_PROMPT,
  createInAppMicroSurveyService,
  fnv1aDigest,
} from "./index";
import type { RebacActorContext } from "./index";

const TENANT_A_ACTOR: RebacActorContext = {
  actorId: "actor-alpha",
  tenantId: "tenant-alpha",
  roles: ["survey_admin"],
};

const TENANT_B_ACTOR: RebacActorContext = {
  actorId: "actor-beta",
  tenantId: "tenant-beta",
  roles: ["survey_admin"],
};

describe("InAppMicroSurveyService (R22-F02)", () => {
  test("creates micro-survey with deterministic FNV-1a digest and deduplicates via Idempotency-Key", () => {
    const service = createInAppMicroSurveyService();
    const first = service.createSurvey(TENANT_A_ACTOR, {
      title: "Checkout Friction Pulse",
      prompt: "What slowed you down during checkout?",
      rule: {
        triggerType: "checkout_drop",
        routePattern: "/checkout/*",
        minOccurrences: 1,
        cooldownMs: 60_000,
        samplingRate: 1,
      },
      idempotencyKey: "idem-create-1",
      nowMs: 1_700_000_000_000,
    });

    const replay = service.createSurvey(TENANT_A_ACTOR, {
      title: "Checkout Friction Pulse",
      prompt: "What slowed you down during checkout?",
      rule: {
        triggerType: "checkout_drop",
        routePattern: "/checkout/*",
        minOccurrences: 1,
        cooldownMs: 60_000,
        samplingRate: 1,
      },
      idempotencyKey: "idem-create-1",
      nowMs: 1_700_000_005_000,
    });

    expect(first.featureId).toBe(FEATURE_ID);
    expect(first.contractTier).toBe(CONTRACT_TIER);
    expect(first.cloudEvent.type).toBe(CLOUD_EVENT_TYPE);
    expect(first.idempotentReplay).toBe(false);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.survey.surveyId).toBe(first.survey.surveyId);
    expect(first.survey.digest).toBe(replay.survey.digest);
    expect(first.survey.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(fnv1aDigest("deterministic-seed")).toBe(fnv1aDigest("deterministic-seed"));

    const listed = service.listSurveys(TENANT_A_ACTOR);
    expect(listed.surveys).toHaveLength(1);
  });

  test("evaluates behavioral trigger rules with cooldown enforcement and sampling controls", () => {
    const service = createInAppMicroSurveyService();
    service.createSurvey(TENANT_A_ACTOR, {
      title: "Rage Click Detector",
      prompt: "Did something on this page fail to respond?",
      rule: {
        triggerType: "rage_click",
        routePattern: "/billing/*",
        minOccurrences: 3,
        cooldownMs: 30_000,
        samplingRate: 1,
      },
      nowMs: 1_700_000_000_000,
    });

    service.createSurvey(TENANT_A_ACTOR, {
      title: "Zero Sample Feature Adoption",
      prompt: "How useful is the new export flow?",
      rule: {
        triggerType: "feature_adoption",
        routePattern: "/reports",
        minOccurrences: 1,
        cooldownMs: 10_000,
        samplingRate: 0,
      },
      nowMs: 1_700_000_000_100,
    });

    const batch = service.evaluateTriggerBatch(TENANT_A_ACTOR, {
      idempotencyKey: "batch-eval-1",
      nowMs: 1_700_000_100_000,
      events: [
        {
          eventId: "ev-1",
          userId: "user-1",
          triggerType: "rage_click",
          route: "/billing/invoices",
          occurrences: 4,
          timestampMs: 1_700_000_010_000,
        },
        {
          eventId: "ev-2",
          userId: "user-1",
          triggerType: "rage_click",
          route: "/billing/invoices",
          occurrences: 5,
          timestampMs: 1_700_000_020_000,
        },
        {
          eventId: "ev-3",
          userId: "user-2",
          triggerType: "feature_adoption",
          route: "/reports",
          occurrences: 1,
          timestampMs: 1_700_000_025_000,
        },
        {
          eventId: "ev-4",
          userId: "user-3",
          triggerType: "page_view",
          route: "/home",
          occurrences: 1,
          timestampMs: 1_700_000_030_000,
        },
      ],
    });

    expect(batch.decisions).toHaveLength(4);
    expect(batch.triggeredCount).toBe(1);
    expect(batch.decisions[0]?.reason).toBe("matched");
    expect(batch.decisions[1]?.reason).toBe("cooldown_active");
    expect(batch.decisions[2]?.reason).toBe("sampled_out");
    expect(batch.decisions[3]?.reason).toBe("no_matching_rule");
  });

  test("enforces SES-2 degraded fallback mode by disabling adaptive targeting and serving static prompt", () => {
    const service = createInAppMicroSurveyService();
    const toggled = service.setDegradedMode(TENANT_A_ACTOR, {
      enabled: true,
      reason: "Upstream adaptive model latency spike",
      idempotencyKey: "degraded-1",
      nowMs: 1_700_000_200_000,
    });

    expect(toggled.state.enabled).toBe(true);
    expect(toggled.state.fallbackPrompt).toBe(STATIC_FALLBACK_PROMPT);

    const batch = service.evaluateTriggerBatch(TENANT_A_ACTOR, {
      events: [
        {
          eventId: "ev-degraded",
          userId: "user-9",
          triggerType: "page_view",
          route: "/unconfigured",
          occurrences: 1,
          timestampMs: 1_700_000_201_000,
        },
      ],
    });

    expect(batch.degradedMode).toBe(true);
    expect(batch.decisions).toHaveLength(1);
    expect(batch.decisions[0]?.triggered).toBe(true);
    expect(batch.decisions[0]?.adaptiveTargetingApplied).toBe(false);
    expect(batch.decisions[0]?.reason).toBe("degraded_static_fallback");
    expect(batch.decisions[0]?.prompt).toBe(STATIC_FALLBACK_PROMPT);
  });

  test("tracks P95 turnaround SLA against the 650ms budget", () => {
    const service = createInAppMicroSurveyService();
    const fastSamples = [120, 180, 220, 260, 310, 340, 410, 450, 500, 610];
    for (const sample of fastSamples) {
      service.recordSyntheticTurnaroundSample(TENANT_A_ACTOR, sample);
    }

    const healthyList = service.listSurveys(TENANT_A_ACTOR);
    expect(healthyList.sla.sampleCount).toBe(10);
    expect(healthyList.sla.slaBudgetMs).toBe(SLA_P95_BUDGET_MS);
    expect(healthyList.sla.p95TurnaroundMs).toBe(610);
    expect(healthyList.sla.withinSla).toBe(true);

    service.recordSyntheticTurnaroundSample(TENANT_A_ACTOR, 720);
    const breachedList = service.listSurveys(TENANT_A_ACTOR);
    expect(breachedList.sla.p95TurnaroundMs).toBe(720);
    expect(breachedList.sla.withinSla).toBe(false);
  });

  test("enforces SES-1 ReBAC tenant isolation on cross-tenant create and archive attempts", () => {
    const service = createInAppMicroSurveyService();
    const created = service.createSurvey(TENANT_A_ACTOR, {
      title: "Tenant A Only",
      prompt: "Rate this workflow",
      rule: {
        triggerType: "page_view",
        routePattern: "/app/*",
        minOccurrences: 1,
        cooldownMs: 5_000,
        samplingRate: 1,
      },
    });

    expect(() =>
      service.createSurvey(TENANT_B_ACTOR, {
        tenantId: "tenant-alpha",
        title: "Forged Cross-Tenant Survey",
        prompt: "Injected",
        rule: {
          triggerType: "page_view",
          routePattern: "*",
          minOccurrences: 1,
          cooldownMs: 1_000,
          samplingRate: 1,
        },
      })
    ).toThrow(MicroSurveyServiceError);

    expect(() => service.archiveSurvey(TENANT_B_ACTOR, created.survey.surveyId)).toThrow(
      MicroSurveyServiceError
    );

    const archived = service.archiveSurvey(TENANT_A_ACTOR, created.survey.surveyId);
    expect(archived.survey.status).toBe("archived");
    expect(service.listSurveys(TENANT_A_ACTOR).surveys).toHaveLength(0);
    expect(service.listSurveys(TENANT_A_ACTOR, true).surveys).toHaveLength(1);
  });
});
