import { describe, expect, test } from "vitest";
import { createSurveyFatigueWindowService, fnv1aHash } from "./index";

describe("SurveyFatigueWindowService", () => {
  test("enforces hard opt-out flag immediately", () => {
    const service = createSurveyFatigueWindowService();
    service.setOptOut({
      tenantId: "tenant-alpha",
      respondentId: "user-1",
      optedOut: true,
      updatedAt: "2026-12-01T10:00:00.000Z",
      reason: "unsubscribe_link",
    });

    const evaluation = service.evaluateSendWindow({
      tenantId: "tenant-alpha",
      respondentId: "user-1",
      now: "2026-12-10T12:00:00.000Z",
    });

    expect(evaluation.eligible).toBe(false);
    expect(evaluation.decision).toBe("blocked_opt_out");
    expect(evaluation.optedOut).toBe(true);
    expect(evaluation.optimalWindow).toBeNull();
    expect(evaluation.nextEligibleAt).toBeNull();
  });

  test("applies 7-day cold-start global cooldown when R07 activity history is insufficient", () => {
    const service = createSurveyFatigueWindowService();
    service.recordActivity({
      tenantId: "tenant-alpha",
      respondentId: "user-cold",
      occurredAt: "2026-12-01T09:00:00.000Z",
      localHour: 9,
    });
    service.recordSurveySent({
      tenantId: "tenant-alpha",
      respondentId: "user-cold",
      surveyId: "nps-q4",
      sentAt: "2026-12-05T10:00:00.000Z",
      completed: true,
      localHour: 10,
    });

    const blocked = service.evaluateSendWindow({
      tenantId: "tenant-alpha",
      respondentId: "user-cold",
      now: "2026-12-10T10:00:00.000Z",
    });

    expect(blocked.eligible).toBe(false);
    expect(blocked.decision).toBe("blocked_cooldown");
    expect(blocked.scoringMode).toBe("cold_start_fallback");
    expect(blocked.cooldownDaysApplied).toBe(7);
    expect(blocked.nextEligibleAt).toBe("2026-12-12T10:00:00.000Z");

    const allowedAfterSevenDays = service.evaluateSendWindow({
      tenantId: "tenant-alpha",
      respondentId: "user-cold",
      now: "2026-12-12T10:00:00.000Z",
    });
    expect(allowedAfterSevenDays.eligible).toBe(true);
    expect(allowedAfterSevenDays.scoringMode).toBe("cold_start_fallback");
  });

  test("scores R07 activity windows deterministically and selects peak active hour", () => {
    const service = createSurveyFatigueWindowService();
    const activeTimestamps = [
      "2026-12-01T14:15:00.000Z",
      "2026-12-02T14:30:00.000Z",
      "2026-12-03T14:45:00.000Z",
      "2026-12-04T15:00:00.000Z",
    ] as const;

    for (const occurredAt of activeTimestamps) {
      service.recordActivity({
        tenantId: "tenant-beta",
        respondentId: "user-warm",
        occurredAt,
        localHour: 19,
        engagementWeight: 2,
      });
    }

    service.recordSurveySent({
      tenantId: "tenant-beta",
      respondentId: "user-warm",
      surveyId: "csat-01",
      sentAt: "2026-11-20T13:30:00.000Z",
      completed: true,
      localHour: 19,
    });

    const first = service.evaluateSendWindow({
      tenantId: "tenant-beta",
      respondentId: "user-warm",
      now: "2026-12-10T10:00:00.000Z",
      timezoneOffsetMinutes: 330,
    });
    const second = service.evaluateSendWindow({
      tenantId: "tenant-beta",
      respondentId: "user-warm",
      now: "2026-12-10T10:00:00.000Z",
      timezoneOffsetMinutes: 330,
    });

    expect(first.eligible).toBe(true);
    expect(first.scoringMode).toBe("lightgbm_r07");
    expect(first.optimalWindow?.bestHour).toBe(19);
    expect(first.optimalWindow?.endHour).toBe(21);
    expect(first.optimalWindow?.predictedResponseLiftPct).toBeGreaterThanOrEqual(25);
    expect(first.candidateScores).toHaveLength(24);
    expect(first.evaluationHash).toBe(second.evaluationHash);
    expect(first.evaluationHash).toHaveLength(8);
    expect(fnv1aHash("deterministic-check")).toBe(fnv1aHash("deterministic-check"));
  });

  test("blocks sending when fatigue score exceeds threshold", () => {
    const service = createSurveyFatigueWindowService();
    for (let index = 0; index < 4; index += 1) {
      service.recordActivity({
        tenantId: "tenant-gamma",
        respondentId: "user-fatigued",
        occurredAt: `2026-12-0${index + 1}T11:00:00.000Z`,
        localHour: 11,
      });
    }

    const surveyDays = ["2026-11-20", "2026-11-24", "2026-11-28", "2026-12-02"] as const;
    for (const day of surveyDays) {
      service.recordSurveySent({
        tenantId: "tenant-gamma",
        respondentId: "user-fatigued",
        surveyId: `survey-${day}`,
        sentAt: `${day}T11:00:00.000Z`,
        completed: false,
        localHour: 11,
      });
    }

    const evaluation = service.evaluateSendWindow({
      tenantId: "tenant-gamma",
      respondentId: "user-fatigued",
      now: "2026-12-08T11:00:00.000Z",
      maxFatigueScore: 70,
    });

    expect(evaluation.eligible).toBe(false);
    expect(evaluation.decision).toBe("blocked_fatigue_threshold");
    expect(evaluation.fatigueScore).toBeGreaterThanOrEqual(70);
    expect(evaluation.nextEligibleAt).toBe("2026-12-11T11:00:00.000Z");
  });

  test("maintains strict tenant isolation for identical respondent IDs", () => {
    const service = createSurveyFatigueWindowService();
    service.setOptOut({
      tenantId: "tenant-one",
      respondentId: "shared-user",
      optedOut: true,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    const tenantOneEval = service.evaluateSendWindow({
      tenantId: "tenant-one",
      respondentId: "shared-user",
      now: "2026-12-10T10:00:00.000Z",
    });
    const tenantTwoEval = service.evaluateSendWindow({
      tenantId: "tenant-two",
      respondentId: "shared-user",
      now: "2026-12-10T10:00:00.000Z",
    });

    expect(tenantOneEval.eligible).toBe(false);
    expect(tenantOneEval.decision).toBe("blocked_opt_out");
    expect(tenantTwoEval.eligible).toBe(true);
    expect(tenantTwoEval.optedOut).toBe(false);
  });

  test("returns accurate respondent fatigue profile with top active hours", () => {
    const service = createSurveyFatigueWindowService();
    service.recordActivity({
      tenantId: "tenant-delta",
      respondentId: "user-profile",
      occurredAt: "2026-12-01T08:00:00.000Z",
      localHour: 8,
      engagementWeight: 1.5,
    });
    service.recordActivity({
      tenantId: "tenant-delta",
      respondentId: "user-profile",
      occurredAt: "2026-12-02T17:00:00.000Z",
      localHour: 17,
      engagementWeight: 2.5,
    });
    service.recordActivity({
      tenantId: "tenant-delta",
      respondentId: "user-profile",
      occurredAt: "2026-12-03T17:30:00.000Z",
      localHour: 17,
      engagementWeight: 2,
    });
    service.recordSurveySent({
      tenantId: "tenant-delta",
      respondentId: "user-profile",
      surveyId: "pulse-1",
      sentAt: "2026-12-04T17:00:00.000Z",
      completed: true,
      localHour: 17,
    });

    const profile = service.getFatigueProfile("tenant-delta", "user-profile", "2026-12-10T10:00:00.000Z");

    expect(profile.activityCount).toBe(3);
    expect(profile.isColdStart).toBe(false);
    expect(profile.surveysSent30d).toBe(1);
    expect(profile.surveysCompleted30d).toBe(1);
    expect(profile.completionRate).toBe(1);
    expect(profile.topActiveHours).toEqual([17, 8]);
  });
});
