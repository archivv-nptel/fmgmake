import { beforeEach, describe, expect, test } from "vitest";
import { resetClosedLoopService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost:3000/api/v2/fmgmake/automated-closed-loop-ticket-sla";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function parseJsonObject(response: Response): Promise<Record<string, unknown>> {
  const data: unknown = await response.json();
  if (!isRecord(data)) {
    throw new Error("Expected JSON object response");
  }
  return data;
}

function getRecord(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const val = obj[key];
  if (!isRecord(val)) {
    throw new Error(`Expected object at key '${key}'`);
  }
  return val;
}

function getArray(obj: Record<string, unknown>, key: string): unknown[] {
  const val = obj[key];
  if (!Array.isArray(val)) {
    throw new Error(`Expected array at key '${key}'`);
  }
  return val;
}

function getString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== "string") {
    throw new Error(`Expected string at key '${key}'`);
  }
  return val;
}

function getNumber(obj: Record<string, unknown>, key: string): number {
  const val = obj[key];
  if (typeof val !== "number") {
    throw new Error(`Expected number at key '${key}'`);
  }
  return val;
}

function buildPostRequest(body: Record<string, unknown>, tenantId?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (tenantId) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function buildGetRequest(query = "", tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(`${BASE_URL}${query}`, {
    method: "GET",
    headers,
  });
}

describe("automated-closed-loop-ticket-sla route", () => {
  beforeEach(() => {
    resetClosedLoopService();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(buildGetRequest());
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      buildPostRequest({
        action: "ingest_survey",
        surveyId: "srv-1",
        customerId: "cust-1",
        surveyType: "nps",
        score: 2,
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant body mismatch or cross-tenant ticket lookup", async () => {
    const mismatchRes = await POST(
      buildPostRequest(
        {
          action: "ingest_survey",
          tenantId: "tenant-other",
          surveyId: "srv-mismatch",
          customerId: "cust-1",
          surveyType: "nps",
          score: 3,
        },
        "tenant-a"
      )
    );
    expect(mismatchRes.status).toBe(403);

    const createRes = await POST(
      buildPostRequest(
        {
          action: "ingest_survey",
          surveyId: "srv-a1",
          customerId: "cust-a1",
          surveyType: "csat",
          score: 1,
        },
        "tenant-a"
      )
    );
    expect(createRes.status).toBe(201);
    const createdJson = await parseJsonObject(createRes);
    const ticket = getRecord(createdJson, "ticket");
    const ticketId = getString(ticket, "ticketId");

    const crossGet = await GET(buildGetRequest(`?ticketId=${encodeURIComponent(ticketId)}`, "tenant-b"));
    expect(crossGet.status).toBe(403);
  });

  test("runs full closed-loop lifecycle via POST and reports rescue rate via GET", async () => {
    const actor = {
      actorId: "agent-10",
      role: "team_lead",
    };

    const ingestRes = await POST(
      buildPostRequest(
        {
          action: "ingest_survey",
          surveyId: "srv-e2e",
          customerId: "cust-e2e",
          customerName: "Rohan Verma",
          surveyType: "nps",
          score: 2,
          comment: "Support response took too long.",
          assignee: actor,
          generateReplyDraft: true,
          nowIso: "2026-07-01T10:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(ingestRes.status).toBe(201);
    const ingestJson = await parseJsonObject(ingestRes);
    const ticket = getRecord(ingestJson, "ticket");
    const ticketId = getString(ticket, "ticketId");
    const replyDraft = getRecord(ticket, "replyDraft");
    expect(getString(replyDraft, "integration")).toBe("R38");

    const inProgressRes = await POST(
      buildPostRequest(
        {
          action: "transition_ticket",
          ticketId,
          targetStatus: "in_progress",
          actor,
          nowIso: "2026-07-01T11:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(inProgressRes.status).toBe(200);

    const resolvedRes = await POST(
      buildPostRequest(
        {
          action: "transition_ticket",
          ticketId,
          targetStatus: "resolved",
          actor,
          nowIso: "2026-07-01T12:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(resolvedRes.status).toBe(200);

    const reSurveyRes = await POST(
      buildPostRequest(
        {
          action: "send_resurvey",
          ticketId,
          actor,
          nowIso: "2026-07-01T13:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(reSurveyRes.status).toBe(200);

    const responseRes = await POST(
      buildPostRequest(
        {
          action: "record_resurvey_response",
          ticketId,
          score: 10,
          nowIso: "2026-07-02T09:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(responseRes.status).toBe(200);

    const metricsRes = await GET(buildGetRequest("?view=metrics", "tenant-a"));
    expect(metricsRes.status).toBe(200);
    const metricsJson = await parseJsonObject(metricsRes);
    const metrics = getRecord(metricsJson, "metrics");
    expect(getNumber(metrics, "rescuedCount")).toBe(1);
    expect(getNumber(metrics, "rescueRatePercent")).toBe(100);
  });

  test("enforces R22 ACL and returns 403 for viewer role on ticket transition", async () => {
    const createRes = await POST(
      buildPostRequest(
        {
          action: "ingest_survey",
          surveyId: "srv-acl",
          customerId: "cust-acl",
          surveyType: "csat",
          score: 2,
          nowIso: "2026-08-01T08:00:00.000Z",
        },
        "tenant-a"
      )
    );
    const createdJson = await parseJsonObject(createRes);
    const ticket = getRecord(createdJson, "ticket");
    const ticketId = getString(ticket, "ticketId");

    const forbiddenRes = await POST(
      buildPostRequest(
        {
          action: "transition_ticket",
          ticketId,
          targetStatus: "in_progress",
          actor: { actorId: "viewer-9", role: "viewer" },
          nowIso: "2026-08-01T09:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(forbiddenRes.status).toBe(403);
  });

  test("detects SLA breaches via POST and exposes R03 webhooks and R26 notifications via GET", async () => {
    await POST(
      buildPostRequest(
        {
          action: "ingest_survey",
          surveyId: "srv-breach",
          customerId: "cust-breach",
          surveyType: "nps",
          score: 0,
          nowIso: "2026-09-01T00:00:00.000Z",
        },
        "tenant-a"
      )
    );

    const breachRes = await POST(
      buildPostRequest(
        {
          action: "check_sla_breaches",
          nowIso: "2026-09-01T06:00:00.000Z",
        },
        "tenant-a"
      )
    );
    expect(breachRes.status).toBe(200);
    const breachJson = await parseJsonObject(breachRes);
    const breachedTickets = getArray(breachJson, "breachedTickets");
    expect(breachedTickets).toHaveLength(1);

    const webhooksRes = await GET(buildGetRequest("?view=webhooks", "tenant-a"));
    expect(webhooksRes.status).toBe(200);
    const webhooksJson = await parseJsonObject(webhooksRes);
    const webhooks = getArray(webhooksJson, "webhooks");
    const hasBreachEvent = webhooks.some(
      (item) => isRecord(item) && item.eventType === "ticket.sla_breached"
    );
    expect(hasBreachEvent).toBe(true);

    const notificationsRes = await GET(buildGetRequest("?view=notifications", "tenant-a"));
    expect(notificationsRes.status).toBe(200);
    const notificationsJson = await parseJsonObject(notificationsRes);
    const notifications = getArray(notificationsJson, "notifications");
    expect(notifications.length).toBeGreaterThanOrEqual(2);
  });
});
