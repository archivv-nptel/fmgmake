import { describe, expect, test } from "vitest";
import { createUnifiedAiRouterService } from "../../../../../../../ai/router";
import { handleDelete, handleGet, handlePost } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/r38-unified-ai-router-dlp-guardrails";

function authHeaders(tenantId = "tenant-alpha", actorId = "actor-1", roles = "admin,operator"): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

describe("R22-F10 r38-unified-ai-router-dlp-guardrails API", () => {
  test("returns 401 when ReBAC auth headers are missing", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        body: JSON.stringify({ action: "route_prompt", prompt: "hello" }),
      })
    );
    const deleteRes = await DELETE(new Request(`${BASE_URL}?traceId=trc-1`, { method: "DELETE" }));

    expect(getRes.status).toBe(401);
    expect(postRes.status).toBe(401);
    expect(deleteRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const service = createUnifiedAiRouterService();

    const getRes = await handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-beta`, {
        method: "GET",
        headers: authHeaders("tenant-alpha"),
      }),
      service
    );
    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha"),
        body: JSON.stringify({
          action: "route_prompt",
          tenantId: "tenant-beta",
          prompt: "Unauthorized tenant write",
        }),
      }),
      service
    );
    const deleteRes = await handleDelete(
      new Request(`${BASE_URL}?tenantId=tenant-beta&traceId=trc-1`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha"),
      }),
      service
    );

    expect(getRes.status).toBe(403);
    expect(postRes.status).toBe(403);
    expect(deleteRes.status).toBe(403);
  });

  test("returns 400 on invalid POST payload, malformed JSON, or missing traceId on DELETE", async () => {
    const service = createUnifiedAiRouterService();

    const badJsonRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-val"),
        body: "{not-json",
      }),
      service
    );
    const badSchemaRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-val"),
        body: JSON.stringify({ action: "route_prompt", prompt: "" }),
      }),
      service
    );
    const missingTraceRes = await handleDelete(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("tenant-val"),
      }),
      service
    );

    expect(badJsonRes.status).toBe(400);
    expect(badSchemaRes.status).toBe(400);
    expect(missingTraceRes.status).toBe(400);
  });

  test("routes prompt with Pareto selection and DLP redaction, then exposes metrics in GET", async () => {
    const service = createUnifiedAiRouterService();

    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route"),
        body: JSON.stringify({
          action: "route_prompt",
          prompt: "Contact dev@meridian.dev with key sk-abcdef1234567890",
          priority: "quality",
          estimatedTokens: 180,
        }),
      }),
      service
    );
    expect(postRes.status).toBe(201);

    const postBody = (await postRes.json()) as {
      trace: {
        selectedRoute: string;
        sanitizedPrompt: string;
        dlpFindings: unknown[];
        traceDigest: string;
      };
    };
    expect(postBody.trace.selectedRoute).toBe("frontier_reasoning");
    expect(postBody.trace.dlpFindings).toHaveLength(2);
    expect(postBody.trace.sanitizedPrompt).toContain("[REDACTED_EMAIL]");
    expect(postBody.trace.sanitizedPrompt).toContain("[REDACTED_API_KEY]");
    expect(postBody.trace.traceDigest).toMatch(/^fnv1a-[0-9a-f]{8}$/);

    const getRes = await handleGet(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-route"),
      }),
      service
    );
    expect(getRes.status).toBe(200);
    const summary = (await getRes.json()) as {
      traces: unknown[];
      metrics: { totalDlpRedacted: number; tokensUsed: number };
    };
    expect(summary.traces).toHaveLength(1);
    expect(summary.metrics.totalDlpRedacted).toBe(1);
    expect(summary.metrics.tokensUsed).toBe(180);
  });

  test("executes SES-2 degraded local fallback drill via POST set_degraded_mode", async () => {
    const service = createUnifiedAiRouterService();

    const toggleRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
          reason: "Upstream cloud outage drill",
        }),
      }),
      service
    );
    expect(toggleRes.status).toBe(200);

    const routeRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "route_prompt",
          prompt: "High-complexity reasoning prompt during outage",
          priority: "quality",
          estimatedTokens: 250,
        }),
      }),
      service
    );
    expect(routeRes.status).toBe(201);

    const body = (await routeRes.json()) as {
      trace: {
        selectedRoute: string;
        egressMode: string;
        degradedMode: boolean;
      };
    };
    expect(body.trace.degradedMode).toBe(true);
    expect(body.trace.selectedRoute).toBe("local_fast");
    expect(body.trace.egressMode).toBe("zero_egress_local");
  });

  test("purges tenant trace by traceId via DELETE and returns 404 when absent", async () => {
    const service = createUnifiedAiRouterService();

    const createdRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-del"),
        body: JSON.stringify({
          action: "route_prompt",
          prompt: "Trace to purge",
          estimatedTokens: 60,
        }),
      }),
      service
    );
    const created = (await createdRes.json()) as { trace: { traceId: string } };

    const deleteRes = await handleDelete(
      new Request(`${BASE_URL}?traceId=${created.trace.traceId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-del"),
      }),
      service
    );
    expect(deleteRes.status).toBe(200);

    const repeatDeleteRes = await handleDelete(
      new Request(`${BASE_URL}?traceId=${created.trace.traceId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-del"),
      }),
      service
    );
    expect(repeatDeleteRes.status).toBe(404);
  });
});
