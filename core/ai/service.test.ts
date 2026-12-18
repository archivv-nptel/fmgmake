import { beforeEach, describe, expect, test } from "vitest";
import {
  ConversationalSurveyProbingService,
  ProbingServiceError,
  R22_F03_CLOUDEVENT_TYPE,
  R22_F03_CONTRACT_TIER,
  R22_F03_FEATURE_ID,
  R22_F03_P95_SLA_TARGET_MS,
  computeFnv1aHex,
} from "./index";
import type { ActorContext } from "./index";

const TENANT_A_ACTOR: ActorContext = {
  actorId: "actor-a-1",
  tenantId: "tenant-alpha",
  roles: ["survey_admin"],
};

const TENANT_B_ACTOR: ActorContext = {
  actorId: "actor-b-1",
  tenantId: "tenant-beta",
  roles: ["survey_admin"],
};

describe("R22-F03 ConversationalSurveyProbingService", () => {
  let service: ConversationalSurveyProbingService;

  beforeEach(() => {
    service = new ConversationalSurveyProbingService();
  });

  test("starts a session with deterministic FNV-1a digest and CloudEvent metadata", () => {
    const started = service.startSession(TENANT_A_ACTOR, {
      surveyId: "survey-nps-q4",
      respondentId: "resp-101",
      maxProbeDepth: 2,
      sessionId: "sess-fixed-1",
    });

    expect(started.idempotentReplay).toBe(false);
    expect(started.data.sessionId).toBe("sess-fixed-1");
    expect(started.data.digest.startsWith("fnv1a-")).toBe(true);
    expect(started.data.turns).toHaveLength(0);
    expect(started.event.type).toBe(R22_F03_CLOUDEVENT_TYPE);
    expect(computeFnv1aHex("deterministic")).toBe(computeFnv1aHex("deterministic"));
  });

  test("generates adaptive probes for vague or negative responses and enforces max probe depth", () => {
    service.startSession(TENANT_A_ACTOR, {
      surveyId: "survey-onboarding",
      respondentId: "resp-202",
      maxProbeDepth: 2,
      sessionId: "sess-depth-1",
    });

    const turn1 = service.submitTurn(TENANT_A_ACTOR, {
      sessionId: "sess-depth-1",
      questionId: "q-ease",
      answer: "okay",
    });
    expect(turn1.data.turns).toHaveLength(1);
    expect(turn1.data.turns[0]?.triggerReason).toBe("vagueness");
    expect(turn1.data.turns[0]?.followUpProbe).not.toBeNull();
    expect(turn1.data.currentProbeDepth).toBe(1);

    const turn2 = service.submitTurn(TENANT_A_ACTOR, {
      sessionId: "sess-depth-1",
      questionId: "q-ease",
      answer: "The setup flow felt slow and confusing during account verification.",
    });
    expect(turn2.data.turns).toHaveLength(2);
    expect(turn2.data.turns[1]?.triggerReason).toBe("negative_sentiment");
    expect(turn2.data.currentProbeDepth).toBe(2);

    const turn3 = service.submitTurn(TENANT_A_ACTOR, {
      sessionId: "sess-depth-1",
      questionId: "q-ease",
      answer: "fine",
    });
    expect(turn3.data.turns).toHaveLength(3);
    expect(turn3.data.turns[2]?.triggerReason).toBe("max_depth_reached");
    expect(turn3.data.turns[2]?.followUpProbe).toBeNull();
    expect(turn3.data.status).toBe("completed");
  });

  test("redacts email, phone, and SSN PII before storing respondent answers", () => {
    service.startSession(TENANT_A_ACTOR, {
      surveyId: "survey-support",
      respondentId: "resp-303",
      sessionId: "sess-pii-1",
    });

    const turn = service.submitTurn(TENANT_A_ACTOR, {
      sessionId: "sess-pii-1",
      questionId: "q-contact",
      answer:
        "Reach me at jane.doe@example.com or 415-555-0199 regarding SSN 123-45-6789 because billing was broken.",
    });

    const storedTurn = turn.data.turns[0];
    expect(storedTurn?.piiRedacted).toBe(true);
    expect(storedTurn?.redactedCategories).toHaveLength(3);
    expect(storedTurn?.respondentAnswer).toContain("[REDACTED_EMAIL]");
    expect(storedTurn?.respondentAnswer).toContain("[REDACTED_PHONE]");
    expect(storedTurn?.respondentAnswer).toContain("[REDACTED_SSN]");
    expect(storedTurn?.respondentAnswer).not.toContain("jane.doe@example.com");
  });

  test("deduplicates requests via Idempotency-Key and synchronizes versions conflict-free", () => {
    const firstStart = service.startSession(
      TENANT_A_ACTOR,
      {
        surveyId: "survey-sync",
        respondentId: "resp-404",
        sessionId: "sess-sync-1",
      },
      "idem-start-1"
    );
    const replayStart = service.startSession(
      TENANT_A_ACTOR,
      {
        surveyId: "survey-sync",
        respondentId: "resp-404",
        sessionId: "sess-sync-1",
      },
      "idem-start-1"
    );

    expect(firstStart.idempotentReplay).toBe(false);
    expect(replayStart.idempotentReplay).toBe(true);
    expect(replayStart.data.digest).toBe(firstStart.data.digest);

    const syncedTurn = service.submitTurn(
      TENANT_A_ACTOR,
      {
        sessionId: "sess-sync-1",
        questionId: "q-sync",
        answer: "maybe",
        expectedVersion: 5,
      },
      "idem-turn-1"
    );
    expect(syncedTurn.data.version).toBe(6);

    const replayTurn = service.submitTurn(
      TENANT_A_ACTOR,
      {
        sessionId: "sess-sync-1",
        questionId: "q-sync",
        answer: "maybe",
        expectedVersion: 5,
      },
      "idem-turn-1"
    );
    expect(replayTurn.idempotentReplay).toBe(true);
    expect(replayTurn.data.turns).toHaveLength(1);
  });

  test("enforces SES-1 ReBAC tenant isolation against cross-tenant IDOR access", () => {
    service.startSession(TENANT_A_ACTOR, {
      surveyId: "survey-private",
      respondentId: "resp-505",
      sessionId: "sess-tenant-a",
    });

    expect(() => service.getSession(TENANT_B_ACTOR, "sess-tenant-a")).toThrow(ProbingServiceError);
    expect(() =>
      service.submitTurn(TENANT_B_ACTOR, {
        sessionId: "sess-tenant-a",
        questionId: "q-1",
        answer: "unauthorized probe",
      })
    ).toThrow(ProbingServiceError);
    expect(() => service.closeSession(TENANT_B_ACTOR, "sess-tenant-a")).toThrow(ProbingServiceError);

    const tenantBList = service.listSessions(TENANT_B_ACTOR);
    expect(tenantBList.sessions).toHaveLength(0);
  });

  test("activates SES-2 degraded static fallback mode and reports compliant P95 SLA telemetry", () => {
    service.startSession(TENANT_A_ACTOR, {
      surveyId: "survey-drill",
      respondentId: "resp-606",
      sessionId: "sess-drill-1",
    });

    const degraded = service.setDegradedMode(TENANT_A_ACTOR, {
      enabled: true,
      reason: "llm_upstream_timeout",
    });
    expect(degraded.data.enabled).toBe(true);

    const turn = service.submitTurn(TENANT_A_ACTOR, {
      sessionId: "sess-drill-1",
      questionId: "q-checkout",
      answer: "The checkout experience was very fast and helpful from start to finish.",
    });

    expect(turn.data.turns[0]?.modeUsed).toBe("degraded_static");
    expect(turn.data.turns[0]?.triggerReason).toBe("degraded_static_fallback");
    expect(turn.data.turns[0]?.followUpProbe).toContain("[q-checkout]");

    const telemetry = service.getSlaTelemetry();
    expect(telemetry.featureId).toBe(R22_F03_FEATURE_ID);
    expect(telemetry.contractTier).toBe(R22_F03_CONTRACT_TIER);
    expect(telemetry.degradedMode).toBe(true);
    expect(telemetry.slaTargetMs).toBe(R22_F03_P95_SLA_TARGET_MS);
    expect(telemetry.slaCompliant).toBe(true);
  });
});
