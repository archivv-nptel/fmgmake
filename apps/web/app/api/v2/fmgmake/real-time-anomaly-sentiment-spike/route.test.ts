import { describe, expect, test } from "vitest";
import { AnomalySentimentSpikeService } from "../../../../../../../core/anomaly-sentiment-spike";
import { createRouteHandlers } from "./handlers";
import { GET as routeGet, POST as routePost } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/real-time-anomaly-sentiment-spike";

function makeRequest(params: {
  readonly method: "GET" | "POST";
  readonly query?: string;
  readonly tenantId?: string;
  readonly body?: unknown;
  readonly rawBody?: string;
}): Request {
  const headers = new Headers();
  if (params.tenantId !== undefined) {
    headers.set("x-tenant-id", params.tenantId);
  }

  let serializedBody: string | undefined;
  if (params.rawBody !== undefined) {
    serializedBody = params.rawBody;
  } else if (params.body !== undefined) {
    serializedBody = JSON.stringify(params.body);
  }

  if (serializedBody !== undefined) {
    headers.set("content-type", "application/json");
  }

  const url = params.query !== undefined ? `${BASE_URL}?${params.query}` : BASE_URL;

  return new Request(url, {
    method: params.method,
    headers,
    ...(serializedBody !== undefined ? { body: serializedBody } : {}),
  });
}

describe("real-time-anomaly-sentiment-spike route", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const handlers = createRouteHandlers(new AnomalySentimentSpikeService());

    const getResponse = await handlers.GET(makeRequest({ method: "GET" }));
    expect(getResponse.status).toBe(401);

    const postResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        body: { action: "configure_monitor", name: "Test", metricType: "csat" },
      })
    );
    expect(postResponse.status).toBe(401);
  });

  test("configures a monitor via POST and lists it via GET", async () => {
    const handlers = createRouteHandlers(new AnomalySentimentSpikeService());

    const createResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        body: {
          action: "configure_monitor",
          monitorId: "csat-main",
          name: "Main CSAT",
          metricType: "csat",
        },
      })
    );
    expect(createResponse.status).toBe(201);
    const createdPayload = (await createResponse.json()) as {
      monitor: { monitorId: string; minSampleSize: number };
    };
    expect(createdPayload.monitor.monitorId).toBe("csat-main");
    expect(createdPayload.monitor.minSampleSize).toBe(30);

    const listResponse = await handlers.GET(
      makeRequest({
        method: "GET",
        tenantId: "tenant-alpha",
        query: "view=monitors",
      })
    );
    expect(listResponse.status).toBe(200);
    const listPayload = (await listResponse.json()) as {
      monitors: Array<{ monitorId: string }>;
    };
    expect(listPayload.monitors).toHaveLength(1);
    expect(listPayload.monitors[0]?.monitorId).toBe("csat-main");
  });

  test("suppresses low-volume windows and triggers critical alerts when sample size is met", async () => {
    const handlers = createRouteHandlers(new AnomalySentimentSpikeService());

    await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        body: {
          action: "configure_monitor",
          monitorId: "nps-core",
          name: "Core NPS",
          metricType: "nps",
        },
      })
    );

    const suppressedResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        body: {
          action: "evaluate_window",
          monitorId: "nps-core",
          windowStart: "2026-12-18T08:00:00Z",
          windowEnd: "2026-12-18T09:00:00Z",
          currentMean: 10,
          currentSampleCount: 15,
          baselineMean: 60,
          baselineStdDev: 5,
        },
      })
    );
    expect(suppressedResponse.status).toBe(200);
    const suppressedPayload = (await suppressedResponse.json()) as {
      evaluation: { status: string; alert: unknown };
    };
    expect(suppressedPayload.evaluation.status).toBe("insufficient_volume");
    expect(suppressedPayload.evaluation.alert).toBeNull();

    const criticalResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        body: {
          action: "evaluate_window",
          monitorId: "nps-core",
          windowStart: "2026-12-18T09:00:00Z",
          windowEnd: "2026-12-18T10:00:00Z",
          currentMean: 40,
          currentSampleCount: 42,
          baselineMean: 60,
          baselineStdDev: 5,
          sampleComments: ["App crashes during signup"],
        },
      })
    );
    expect(criticalResponse.status).toBe(200);
    const criticalPayload = (await criticalResponse.json()) as {
      evaluation: {
        status: string;
        severity: string;
        direction: string;
        alert: { channels: string[] } | null;
        rootCausePrompt: { targetWorkflow: string } | null;
      };
    };
    expect(criticalPayload.evaluation.status).toBe("evaluated");
    expect(criticalPayload.evaluation.severity).toBe("critical");
    expect(criticalPayload.evaluation.direction).toBe("drop");
    expect(criticalPayload.evaluation.alert?.channels).toEqual(["r03_in_app", "r21_webhook_slack"]);
    expect(criticalPayload.evaluation.rootCausePrompt?.targetWorkflow).toBe("r38_root_cause_summary");
  });

  test("returns 403 on cross-tenant monitor evaluation, alert lookup, or mismatched tenantId", async () => {
    const handlers = createRouteHandlers(new AnomalySentimentSpikeService());

    await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        body: {
          action: "configure_monitor",
          monitorId: "alpha-only",
          name: "Alpha Monitor",
          metricType: "sentiment",
        },
      })
    );

    const crossEvalResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-beta",
        body: {
          action: "evaluate_window",
          monitorId: "alpha-only",
          windowStart: "2026-12-18T10:00:00Z",
          windowEnd: "2026-12-18T11:00:00Z",
          currentMean: 0.9,
          currentSampleCount: 35,
          baselineMean: 0.2,
          baselineStdDev: 0.1,
        },
      })
    );
    expect(crossEvalResponse.status).toBe(403);

    const crossAlertResponse = await handlers.GET(
      makeRequest({
        method: "GET",
        tenantId: "tenant-beta",
        query: "view=alerts&monitorId=alpha-only",
      })
    );
    expect(crossAlertResponse.status).toBe(403);

    const mismatchedBodyResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-beta",
        body: {
          action: "configure_monitor",
          tenantId: "tenant-alpha",
          name: "Mismatch",
          metricType: "csat",
        },
      })
    );
    expect(mismatchedBodyResponse.status).toBe(403);
  });

  test("returns 400 on invalid JSON or unsupported action and supports route.ts exports", async () => {
    const handlers = createRouteHandlers(new AnomalySentimentSpikeService());

    const invalidJsonResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        rawBody: "{not-json",
      })
    );
    expect(invalidJsonResponse.status).toBe(400);

    const badActionResponse = await handlers.POST(
      makeRequest({
        method: "POST",
        tenantId: "tenant-alpha",
        body: { action: "unknown_action" },
      })
    );
    expect(badActionResponse.status).toBe(400);

    const defaultGet = await routeGet(makeRequest({ method: "GET", tenantId: "tenant-route-check" }));
    expect(defaultGet.status).toBe(200);

    const defaultPost = await routePost(
      makeRequest({
        method: "POST",
        tenantId: "tenant-route-check",
        body: {
          action: "configure_monitor",
          name: "Route Export Smoke Test",
          metricType: "csat",
        },
      })
    );
    expect(defaultPost.status).toBe(201);
  });
});
