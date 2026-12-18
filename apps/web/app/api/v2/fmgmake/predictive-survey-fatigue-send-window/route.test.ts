import { describe, expect, test } from "vitest";
import { createSurveyFatigueWindowService } from "../../../../../../../core/survey-fatigue-window";
import { handleGet, handlePost } from "./handlers";

const BASE_URL = "https://fmgmake.local/api/v2/fmgmake/predictive-survey-fatigue-send-window";

function postRequest(body: unknown): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("predictive-survey-fatigue-send-window API handlers", () => {
  test("POST record_activity records R07 activity event and returns 201", async () => {
    const service = createSurveyFatigueWindowService();
    const response = await handlePost(
      postRequest({
        action: "record_activity",
        tenantId: "tenant-api-1",
        respondentId: "resp-101",
        occurredAt: "2026-12-01T15:00:00.000Z",
        localHour: 15,
        channel: "web",
        engagementWeight: 1.5,
      }),
      service
    );

    expect(response.status).toBe(201);
    const data = (await response.json()) as {
      ok: boolean;
      event: { eventId: string; localHour: number; channel: string };
    };
    expect(data.ok).toBe(true);
    expect(data.event.localHour).toBe(15);
    expect(data.event.channel).toBe("web");
    expect(data.event.eventId.startsWith("act_")).toBe(true);
  });

  test("POST record_survey_sent and evaluate_send_window enforce cold-start 7-day cooldown", async () => {
    const service = createSurveyFatigueWindowService();
    const sentResponse = await handlePost(
      postRequest({
        action: "record_survey_sent",
        tenantId: "tenant-api-2",
        respondentId: "resp-202",
        surveyId: "nps-2026",
        sentAt: "2026-12-05T09:00:00.000Z",
        completed: true,
        localHour: 9,
      }),
      service
    );
    expect(sentResponse.status).toBe(201);

    const evalResponse = await handlePost(
      postRequest({
        action: "evaluate_send_window",
        tenantId: "tenant-api-2",
        respondentId: "resp-202",
        now: "2026-12-09T09:00:00.000Z",
      }),
      service
    );
    expect(evalResponse.status).toBe(200);
    const data = (await evalResponse.json()) as {
      ok: boolean;
      evaluation: {
        eligible: boolean;
        decision: string;
        cooldownDaysApplied: number;
        nextEligibleAt: string;
      };
    };
    expect(data.ok).toBe(true);
    expect(data.evaluation.eligible).toBe(false);
    expect(data.evaluation.decision).toBe("blocked_cooldown");
    expect(data.evaluation.cooldownDaysApplied).toBe(7);
    expect(data.evaluation.nextEligibleAt).toBe("2026-12-12T09:00:00.000Z");
  });

  test("POST set_opt_out immediately blocks subsequent evaluate_send_window calls", async () => {
    const service = createSurveyFatigueWindowService();
    const optOutResponse = await handlePost(
      postRequest({
        action: "set_opt_out",
        tenantId: "tenant-api-3",
        respondentId: "resp-303",
        optedOut: true,
        reason: "gdpr_opt_out",
      }),
      service
    );
    expect(optOutResponse.status).toBe(200);

    const evalResponse = await handlePost(
      postRequest({
        action: "evaluate_send_window",
        tenantId: "tenant-api-3",
        respondentId: "resp-303",
        now: "2026-12-15T12:00:00.000Z",
      }),
      service
    );
    expect(evalResponse.status).toBe(200);
    const data = (await evalResponse.json()) as {
      ok: boolean;
      evaluation: { eligible: boolean; decision: string; optedOut: boolean };
    };
    expect(data.evaluation.eligible).toBe(false);
    expect(data.evaluation.decision).toBe("blocked_opt_out");
    expect(data.evaluation.optedOut).toBe(true);
  });

  test("GET returns tenant-isolated respondent fatigue profile", async () => {
    const service = createSurveyFatigueWindowService();
    service.recordActivity({
      tenantId: "tenant-a",
      respondentId: "resp-shared",
      occurredAt: "2026-12-01T18:00:00.000Z",
      localHour: 18,
    });

    const tenantAResponse = await handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-a&respondentId=resp-shared&now=2026-12-10T10:00:00.000Z`),
      service
    );
    const tenantBResponse = await handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-b&respondentId=resp-shared&now=2026-12-10T10:00:00.000Z`),
      service
    );

    expect(tenantAResponse.status).toBe(200);
    expect(tenantBResponse.status).toBe(200);

    const dataA = (await tenantAResponse.json()) as {
      ok: boolean;
      profile: { activityCount: number; topActiveHours: number[] };
    };
    const dataB = (await tenantBResponse.json()) as {
      ok: boolean;
      profile: { activityCount: number; topActiveHours: number[] };
    };

    expect(dataA.profile.activityCount).toBe(1);
    expect(dataA.profile.topActiveHours).toEqual([18]);
    expect(dataB.profile.activityCount).toBe(0);
    expect(dataB.profile.topActiveHours).toEqual([]);
  });

  test("GET returns 400 when tenantId or respondentId is missing", async () => {
    const service = createSurveyFatigueWindowService();
    const response = await handleGet(new Request(`${BASE_URL}?tenantId=tenant-only`), service);

    expect(response.status).toBe(400);
    const data = (await response.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error).toContain("respondentId");
  });

  test("POST returns 400 on invalid JSON or unsupported action", async () => {
    const service = createSurveyFatigueWindowService();
    const badJsonResponse = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{invalid-json",
      }),
      service
    );
    expect(badJsonResponse.status).toBe(400);

    const unsupportedResponse = await handlePost(
      postRequest({
        action: "unknown_action",
        tenantId: "tenant-x",
        respondentId: "resp-x",
      }),
      service
    );
    expect(unsupportedResponse.status).toBe(400);
    const data = (await unsupportedResponse.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error).toContain("Unsupported action");
  });
});
