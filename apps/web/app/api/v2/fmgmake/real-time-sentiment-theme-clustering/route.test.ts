import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  FEATURE_ID,
  defaultRealTimeService,
} from "../../../../../../../core/real-time/index";
import type {
  AnalyzeResponseOutcome,
  ClusterOverview,
  DegradedModeOutcome,
  DeleteClusterOutcome,
  RecomputeClustersOutcome,
} from "../../../../../../../core/real-time/index";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://api.meridian.local/api/v2/fmgmake/real-time-sentiment-theme-clustering";

function authHeaders(tenantId = "tenant-a", extra: Record<string, string> = {}): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": "actor-1",
    "x-tenant-id": tenantId,
    "x-actor-roles": "analyst,admin",
    ...extra,
  };
}

describe("R22-F04 API route", () => {
  beforeEach(() => {
    defaultRealTimeService.reset();
  });

  test("returns 401 when required SES-1 ReBAC auth headers are missing", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "recompute_clusters" }),
      })
    );
    expect(postRes.status).toBe(401);

    const deleteRes = DELETE(new Request(`${BASE_URL}?clusterId=clu-123`, { method: "DELETE" }));
    expect(deleteRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const seedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "analyze_response",
          responseId: "resp-a1",
          surveyId: "srv-a",
          text: "Great support experience.",
        }),
      })
    );
    const seeded = (await seedRes.json()) as AnalyzeResponseOutcome;
    const clusterId = seeded.updatedClusters[0].clusterId;

    const getIdor = GET(
      new Request(`${BASE_URL}?tenantId=tenant-b`, {
        method: "GET",
        headers: authHeaders("tenant-a"),
      })
    );
    expect(getIdor.status).toBe(403);

    const postIdor = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "recompute_clusters",
          tenantId: "tenant-b",
        }),
      })
    );
    expect(postIdor.status).toBe(403);

    const deleteIdor = DELETE(
      new Request(`${BASE_URL}?clusterId=${clusterId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-b"),
      })
    );
    expect(deleteIdor.status).toBe(403);
  });

  test("returns 400 on invalid POST payload or missing DELETE clusterId", async () => {
    const badPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "analyze_response",
          responseId: "",
          surveyId: "srv-1",
          text: "",
        }),
      })
    );
    expect(badPost.status).toBe(400);

    const badDelete = DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("tenant-a"),
      })
    );
    expect(badDelete.status).toBe(400);
  });

  test("analyzes sentiment, clusters themes, and enforces Idempotency-Key deduplication", async () => {
    const payload = JSON.stringify({
      action: "analyze_response",
      responseId: "resp-100",
      surveyId: "srv-100",
      text: "Onboarding was smooth and pricing is affordable.",
    });

    const firstRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", { "Idempotency-Key": "key-100" }),
        body: payload,
      })
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as AnalyzeResponseOutcome;
    expect(firstBody.featureId).toBe(FEATURE_ID);
    expect(firstBody.event.type).toBe(CLOUD_EVENT_TYPE);
    expect(firstBody.result.polarity).toBe("positive");
    expect(firstBody.idempotentReplay).toBe(false);

    const replayRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", { "Idempotency-Key": "key-100" }),
        body: payload,
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as AnalyzeResponseOutcome;
    expect(replayBody.idempotentReplay).toBe(true);

    const overviewRes = GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-a"),
      })
    );
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as ClusterOverview;
    expect(overview.totalResponses).toBe(1);
    expect(overview.clusters).toHaveLength(2);
  });

  test("executes SES-2 degraded fallback mode drill and recomputes clusters", async () => {
    const enableRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", { "Idempotency-Key": "deg-1" }),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
        }),
      })
    );
    expect(enableRes.status).toBe(200);
    const degradedBody = (await enableRes.json()) as DegradedModeOutcome;
    expect(degradedBody.degradedMode).toBe(true);
    expect(degradedBody.enrichmentMode).toBe("lexicon_fallback");

    const analyzeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "analyze_response",
          responseId: "resp-deg-1",
          surveyId: "srv-deg",
          text: "UX is intuitive but performance is slow.",
        }),
      })
    );
    expect(analyzeRes.status).toBe(201);
    const analyzed = (await analyzeRes.json()) as AnalyzeResponseOutcome;
    expect(analyzed.result.enrichmentMode).toBe("lexicon_fallback");
    expect(analyzed.result.degradedMode).toBe(true);

    const recomputeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", { "Idempotency-Key": "rec-1" }),
        body: JSON.stringify({ action: "recompute_clusters" }),
      })
    );
    expect(recomputeRes.status).toBe(200);
    const recomputed = (await recomputeRes.json()) as RecomputeClustersOutcome;
    expect(recomputed.clusters).toHaveLength(2);
  });

  test("deletes a tenant-owned cluster by clusterId and returns 404 when already removed", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a"),
        body: JSON.stringify({
          action: "analyze_response",
          responseId: "resp-del-1",
          surveyId: "srv-del",
          text: "Support team was very responsive.",
        }),
      })
    );
    const created = (await createRes.json()) as AnalyzeResponseOutcome;
    const clusterId = created.updatedClusters[0].clusterId;

    const deleteRes = DELETE(
      new Request(`${BASE_URL}?clusterId=${clusterId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-a"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const deletedBody = (await deleteRes.json()) as DeleteClusterOutcome;
    expect(deletedBody.deleted).toBe(true);

    const missingRes = DELETE(
      new Request(`${BASE_URL}?clusterId=${clusterId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-a"),
      })
    );
    expect(missingRes.status).toBe(404);
  });
});
