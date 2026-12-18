import { beforeEach, describe, expect, test } from "vitest";
import { STATIC_FALLBACK_PROMPT } from "../../../../../../../core/in-app";
import type {
  ArchiveSurveyResult,
  CreateSurveyResult,
  DegradedModeResult,
  EvaluateTriggerBatchResult,
  ListMicroSurveysResult,
} from "../../../../../../../core/in-app";
import { resetDefaultMicroSurveyService } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/in-app-behavioral-micro-surveys";

function buildHeaders(
  tenantId: string,
  actorId = "actor-1",
  extra?: Readonly<Record<string, string>>
): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": "survey_admin,operator",
  });
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      headers.set(key, value);
    }
  }
  return headers;
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("R22-F02 API Route (/api/v2/fmgmake/in-app-behavioral-micro-surveys)", () => {
  beforeEach(() => {
    resetDefaultMicroSurveyService();
  });

  test("returns 401 when ReBAC authentication headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_degraded_mode", enabled: true }),
      })
    );
    expect(postRes.status).toBe(401);

    const delRes = DELETE(new Request(`${BASE_URL}?surveyId=msv_1`, { method: "DELETE" }));
    expect(delRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across POST, GET, and DELETE", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "create_survey",
          title: "Alpha Checkout Pulse",
          prompt: "Why did you leave checkout?",
          rule: {
            triggerType: "checkout_drop",
            routePattern: "/checkout/*",
            minOccurrences: 1,
            cooldownMs: 30_000,
            samplingRate: 1,
          },
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = await readJson<CreateSurveyResult>(createRes);

    const forgedCreateRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-beta"),
        body: JSON.stringify({
          action: "create_survey",
          tenantId: "tenant-alpha",
          title: "Forged",
          prompt: "Forged",
          rule: {
            triggerType: "page_view",
            routePattern: "*",
            minOccurrences: 1,
            cooldownMs: 1_000,
            samplingRate: 1,
          },
        }),
      })
    );
    expect(forgedCreateRes.status).toBe(403);

    const forgedGetRes = GET(
      new Request(`${BASE_URL}?tenantId=tenant-alpha`, {
        method: "GET",
        headers: buildHeaders("tenant-beta"),
      })
    );
    expect(forgedGetRes.status).toBe(403);

    const forgedDeleteRes = DELETE(
      new Request(`${BASE_URL}?surveyId=${createdBody.survey.surveyId}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-beta"),
      })
    );
    expect(forgedDeleteRes.status).toBe(403);
  });

  test("returns 400 on invalid JSON, invalid POST schema, or missing DELETE surveyId", async () => {
    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: "{not-valid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badSchemaRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "create_survey",
          title: "",
          prompt: "Missing valid sampling rate",
          rule: {
            triggerType: "page_view",
            routePattern: "/home",
            minOccurrences: 1,
            cooldownMs: 1_000,
            samplingRate: 2.5,
          },
        }),
      })
    );
    expect(badSchemaRes.status).toBe(400);

    const missingIdRes = DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: buildHeaders("tenant-alpha"),
      })
    );
    expect(missingIdRes.status).toBe(400);
  });

  test("handles happy path create, Idempotency-Key replay, trigger evaluation, GET telemetry, and DELETE archive", async () => {
    const createPayload = {
      action: "create_survey",
      title: "Feature Adoption Check",
      prompt: "How clear was the new dashboard?",
      rule: {
        triggerType: "feature_adoption",
        routePattern: "/dashboard/*",
        minOccurrences: 1,
        cooldownMs: 60_000,
        samplingRate: 1,
      },
    };

    const firstCreate = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "route-idem-1",
        }),
        body: JSON.stringify(createPayload),
      })
    );
    expect(firstCreate.status).toBe(201);
    const firstBody = await readJson<CreateSurveyResult>(firstCreate);

    const replayCreate = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "route-idem-1",
        }),
        body: JSON.stringify(createPayload),
      })
    );
    expect(replayCreate.status).toBe(200);
    const replayBody = await readJson<CreateSurveyResult>(replayCreate);
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.survey.surveyId).toBe(firstBody.survey.surveyId);

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-1", {
          "Idempotency-Key": "route-eval-1",
        }),
        body: JSON.stringify({
          action: "evaluate_trigger",
          events: [
            {
              eventId: "ev-100",
              userId: "u-42",
              triggerType: "feature_adoption",
              route: "/dashboard/overview",
              occurrences: 2,
              timestampMs: 1_700_000_500_000,
            },
          ],
        }),
      })
    );
    expect(evalRes.status).toBe(200);
    const evalBody = await readJson<EvaluateTriggerBatchResult>(evalRes);
    expect(evalBody.triggeredCount).toBe(1);
    expect(evalBody.decisions).toHaveLength(1);

    const listRes = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: buildHeaders("tenant-alpha"),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = await readJson<ListMicroSurveysResult>(listRes);
    expect(listBody.surveys).toHaveLength(1);
    expect(listBody.sla.sampleCount).toBe(1);
    expect(listBody.sla.withinSla).toBe(true);

    const delRes = DELETE(
      new Request(`${BASE_URL}?surveyId=${firstBody.survey.surveyId}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-alpha"),
      })
    );
    expect(delRes.status).toBe(200);
    const delBody = await readJson<ArchiveSurveyResult>(delRes);
    expect(delBody.survey.status).toBe("archived");
  });

  test("executes SES-2 degraded fallback drill via POST and serves static prompt", async () => {
    const toggleRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "SES-2 drill",
        }),
      })
    );
    expect(toggleRes.status).toBe(200);
    const toggleBody = await readJson<DegradedModeResult>(toggleRes);
    expect(toggleBody.state.enabled).toBe(true);

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "evaluate_trigger",
          events: [
            {
              eventId: "ev-fallback",
              userId: "u-99",
              triggerType: "rage_click",
              route: "/checkout/pay",
              occurrences: 5,
              timestampMs: 1_700_000_600_000,
            },
          ],
        }),
      })
    );
    expect(evalRes.status).toBe(200);
    const evalBody = await readJson<EvaluateTriggerBatchResult>(evalRes);
    expect(evalBody.degradedMode).toBe(true);
    expect(evalBody.decisions).toHaveLength(1);
    expect(evalBody.decisions[0]?.reason).toBe("degraded_static_fallback");
    expect(evalBody.decisions[0]?.adaptiveTargetingApplied).toBe(false);
    expect(evalBody.decisions[0]?.prompt).toBe(STATIC_FALLBACK_PROMPT);
  });
});
