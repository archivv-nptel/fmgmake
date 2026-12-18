import { beforeEach, describe, expect, test } from "vitest";
import {
  R22_F03_CLOUDEVENT_TYPE,
  R22_F03_CONTRACT_TIER,
  R22_F03_FEATURE_ID,
  defaultProbingService,
} from "../../../../../../../core/ai";
import type { ProbingSession, SlaTelemetry } from "../../../../../../../core/ai";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/ai-conversational-survey-probing";

function buildAuthHeaders(tenantId: string, actorId: string, extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set("x-actor-id", actorId);
  headers.set("x-tenant-id", tenantId);
  headers.set("x-actor-roles", "survey_admin");
  headers.set("content-type", "application/json");
  return headers;
}

describe("R22-F03 AI Conversational Survey Probing Route", () => {
  beforeEach(() => {
    defaultProbingService.reset();
  });

  test("returns 401 when ReBAC auth headers are missing", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "x-actor-id": "only-actor" },
        body: JSON.stringify({
          action: "start_session",
          surveyId: "s-1",
          respondentId: "r-1",
        }),
      })
    );
    expect(postRes.status).toBe(401);

    const delRes = await DELETE(new Request(`${BASE_URL}?sessionId=sess-1`, { method: "DELETE" }));
    expect(delRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "start_session",
          surveyId: "survey-idor",
          respondentId: "resp-1",
          sessionId: "sess-idor-1",
        }),
      })
    );
    expect(createRes.status).toBe(201);

    const idorGet = await GET(
      new Request(`${BASE_URL}?sessionId=sess-idor-1`, {
        method: "GET",
        headers: buildAuthHeaders("tenant-beta", "actor-b"),
      })
    );
    expect(idorGet.status).toBe(403);

    const idorPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-beta", "actor-b"),
        body: JSON.stringify({
          action: "submit_turn",
          sessionId: "sess-idor-1",
          questionId: "q-1",
          answer: "cross tenant write",
        }),
      })
    );
    expect(idorPost.status).toBe(403);

    const idorDelete = await DELETE(
      new Request(`${BASE_URL}?sessionId=sess-idor-1`, {
        method: "DELETE",
        headers: buildAuthHeaders("tenant-beta", "actor-b"),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 on malformed JSON, invalid action payload, or missing DELETE sessionId", async () => {
    const malformedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
        body: "{not-valid-json",
      })
    );
    expect(malformedRes.status).toBe(400);

    const invalidActionRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "start_session",
          surveyId: "",
          respondentId: "resp-1",
        }),
      })
    );
    expect(invalidActionRes.status).toBe(400);

    const missingSessionIdRes = await DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(missingSessionIdRes.status).toBe(400);
  });

  test("supports conversational probing lifecycle with Idempotency-Key deduplication and DELETE closure", async () => {
    const startReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildAuthHeaders("tenant-alpha", "actor-a", {
        "Idempotency-Key": "route-idem-start-1",
      }),
      body: JSON.stringify({
        action: "start_session",
        surveyId: "survey-csat",
        respondentId: "resp-77",
        maxProbeDepth: 2,
        sessionId: "sess-csat-77",
      }),
    });
    const startRes = await POST(startReq);
    expect(startRes.status).toBe(201);
    expect(startRes.headers.get("x-feature-id")).toBe(R22_F03_FEATURE_ID);
    expect(startRes.headers.get("x-contract-tier")).toBe(R22_F03_CONTRACT_TIER);

    const replayStartRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a", {
          "Idempotency-Key": "route-idem-start-1",
        }),
        body: JSON.stringify({
          action: "start_session",
          surveyId: "survey-csat",
          respondentId: "resp-77",
          maxProbeDepth: 2,
          sessionId: "sess-csat-77",
        }),
      })
    );
    expect(replayStartRes.status).toBe(200);
    const replayPayload: { idempotentReplay: boolean; event: { type: string } } = await replayStartRes.json();
    expect(replayPayload.idempotentReplay).toBe(true);
    expect(replayPayload.event.type).toBe(R22_F03_CLOUDEVENT_TYPE);

    const turnRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a", {
          "Idempotency-Key": "route-idem-turn-1",
        }),
        body: JSON.stringify({
          action: "submit_turn",
          sessionId: "sess-csat-77",
          questionId: "q-overall",
          answer: "fine",
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    const turnBody: { session: ProbingSession } = await turnRes.json();
    expect(turnBody.session.turns).toHaveLength(1);
    expect(turnBody.session.turns[0]?.followUpProbe).not.toBeNull();

    const closeRes = await DELETE(
      new Request(`${BASE_URL}?sessionId=sess-csat-77`, {
        method: "DELETE",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(closeRes.status).toBe(200);
    const closedBody: { session: ProbingSession } = await closeRes.json();
    expect(closedBody.session.status).toBe("closed");
  });

  test("executes SES-2 degraded fallback drill and reports SLA telemetry via GET", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "start_session",
          surveyId: "survey-fallback",
          respondentId: "resp-88",
          sessionId: "sess-fallback-88",
        }),
      })
    );

    const toggleRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "model_latency_spike",
        }),
      })
    );
    expect(toggleRes.status).toBe(200);

    const turnRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "submit_turn",
          sessionId: "sess-fallback-88",
          questionId: "q-reliability",
          answer: "Everything worked smoothly and quickly with zero errors.",
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    const turnBody: { session: ProbingSession } = await turnRes.json();
    expect(turnBody.session.turns[0]?.modeUsed).toBe("degraded_static");
    expect(turnBody.session.turns[0]?.triggerReason).toBe("degraded_static_fallback");

    const listRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: buildAuthHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody: { sessions: ProbingSession[]; telemetry: SlaTelemetry } = await listRes.json();
    expect(listBody.sessions).toHaveLength(1);
    expect(listBody.telemetry.degradedMode).toBe(true);
    expect(listBody.telemetry.slaCompliant).toBe(true);
  });
});
