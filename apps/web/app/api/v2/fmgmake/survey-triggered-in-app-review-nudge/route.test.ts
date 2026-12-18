import { describe, expect, test } from "vitest";
import { ReviewNudgeService } from "../../../../../../../core/review-nudge";
import { handleGetReviewNudge, handlePostReviewNudge } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge";

function makeRequest(method: "GET" | "POST", url: string, tenantId?: string, body?: unknown): Request {
  const headers = new Headers();
  if (tenantId) {
    headers.set("x-tenant-id", tenantId);
  }
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function extractConfigId(payload: unknown): string {
  if (typeof payload !== "object" || payload === null || !("config" in payload)) {
    return "";
  }
  const config = payload.config;
  if (typeof config !== "object" || config === null || !("id" in config)) {
    return "";
  }
  return typeof config.id === "string" ? config.id : "";
}

describe("R22-F61 API route handlers", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(makeRequest("GET", BASE_URL));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      makeRequest("POST", BASE_URL, undefined, { action: "lint_copy", copy: "Hello" })
    );
    expect(postRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant body/query mismatch and cross-tenant configId access", async () => {
    const service = new ReviewNudgeService();

    const mismatchGet = await handleGetReviewNudge(
      makeRequest("GET", `${BASE_URL}?tenantId=tenant-b`, "tenant-a"),
      service
    );
    expect(mismatchGet.status).toBe(403);

    const mismatchPost = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-a", {
        action: "lint_copy",
        tenantId: "tenant-b",
        copy: "Honest feedback welcome.",
      }),
      service
    );
    expect(mismatchPost.status).toBe(403);

    const createRes = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-a", {
        action: "create_config",
        surveyId: "nps-1",
        name: "Tenant A Nudge",
        promptCopy: "Share an honest review on G2 or Trustpilot.",
        platforms: [{ platform: "g2", destinationId: "tenant-a-app", priority: 1, enabled: true }],
      }),
      service
    );
    expect(createRes.status).toBe(201);
    const createdPayload: unknown = await createRes.json();
    const configId = extractConfigId(createdPayload);
    expect(configId.length).toBeGreaterThan(0);

    const crossTenantEval = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-b", {
        action: "evaluate_survey",
        configId,
        respondentId: "resp-1",
        npsScore: 10,
      }),
      service
    );
    expect(crossTenantEval.status).toBe(403);
  });

  test("lint_copy action flags non-compliant FTC wording and returns neutral suggestion", async () => {
    const service = new ReviewNudgeService();
    const response = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-lint", {
        action: "lint_copy",
        copy: "Leave us a 5-star review only if you loved it!",
      }),
      service
    );

    expect(response.status).toBe(200);
    const data = await response.text();
    expect(data).toContain('"compliant":false');
    expect(data).toContain("FTC_STAR_SOLICITATION");
    expect(data).toContain("FTC_CONDITIONAL_GATING");
  });

  test("rejects create_config with 422 when FTC compliance rules are violated", async () => {
    const service = new ReviewNudgeService();
    const response = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-ftc", {
        action: "create_config",
        surveyId: "nps-bad",
        name: "Gated Campaign",
        promptCopy: "Please leave us a 5-star review!",
        blockNonPromoters: true,
        platforms: [{ platform: "play_store", destinationId: "com.example.bad", priority: 1, enabled: true }],
      }),
      service
    );

    expect(response.status).toBe(422);
    const text = await response.text();
    expect(text).toContain("COMPLIANCE_VIOLATION");
    expect(text).toContain("FTC_REVIEW_GATING_BLOCKED");
  });

  test("executes full lifecycle: create_config, evaluate_survey, record_conversion, and GET summary/metrics/events", async () => {
    const service = new ReviewNudgeService();

    const createRes = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-flow", {
        action: "create_config",
        surveyId: "nps-main",
        name: "Main In-App Nudge",
        promptCopy: "Thanks for your feedback! Share an honest review on any platform below.",
        platforms: [
          { platform: "app_store", destinationId: "11223344", priority: 1, enabled: true },
          { platform: "trustpilot", destinationId: "flow.example", priority: 2, enabled: true },
        ],
      }),
      service
    );
    expect(createRes.status).toBe(201);
    const createPayload: unknown = await createRes.json();
    const configId = extractConfigId(createPayload);
    expect(configId.length).toBeGreaterThan(0);

    const evalRes = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-flow", {
        action: "evaluate_survey",
        configId,
        respondentId: "cust-42",
        npsScore: 9,
        preferredPlatform: "trustpilot",
        evaluatedAt: "2026-12-18T08:00:00.000Z",
      }),
      service
    );
    expect(evalRes.status).toBe(200);
    const evalText = await evalRes.text();
    expect(evalText).toContain('"branchAction":"nudge_deep_link"');
    expect(evalText).toContain("https://www.trustpilot.com/evaluate/flow.example");
    expect(evalText).toContain('"schemaVersion":"r03.v1"');
    expect(evalText).toContain('"trackingSchema":"r26.v1"');

    const convRes = await handlePostReviewNudge(
      makeRequest("POST", BASE_URL, "tenant-flow", {
        action: "record_conversion",
        configId,
        respondentId: "cust-42",
        platform: "trustpilot",
        segment: "promoter",
        stage: "review_submitted",
        recordedAt: "2026-12-18T08:05:00.000Z",
      }),
      service
    );
    expect(convRes.status).toBe(200);

    const metricsRes = await handleGetReviewNudge(
      makeRequest("GET", `${BASE_URL}?view=metrics&configId=${configId}&windowDays=10`, "tenant-flow"),
      service
    );
    expect(metricsRes.status).toBe(200);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain('"reviewsSubmitted":1');
    expect(metricsText).toContain('"reviewVelocityPerDay":0.1');

    const eventsRes = await handleGetReviewNudge(
      makeRequest("GET", `${BASE_URL}?view=events&configId=${configId}`, "tenant-flow"),
      service
    );
    expect(eventsRes.status).toBe(200);
    const eventsText = await eventsRes.text();
    expect(eventsText).toContain("review_nudge.evaluated");
    expect(eventsText).toContain("review_nudge.review_submitted");
  });
});
