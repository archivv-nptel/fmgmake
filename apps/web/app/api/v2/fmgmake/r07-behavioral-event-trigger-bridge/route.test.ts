import { describe, expect, test } from "vitest";
import { z } from "zod";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://fmgmake.local/api/v2/fmgmake/r07-behavioral-event-trigger-bridge";

const subscriptionResponseSchema = z.object({
  cookieFree: z.literal(true),
  subscription: z.object({
    subscriptionId: z.string(),
    tenantId: z.string(),
    eventName: z.string(),
    surveyId: z.string(),
    cookieFree: z.literal(true),
  }),
});

const getResponseSchema = z.object({
  cookieFree: z.literal(true),
  subscriptions: z.array(
    z.object({
      subscriptionId: z.string(),
      eventName: z.string(),
    })
  ),
  metrics: z.object({
    tenantId: z.string(),
    cookieFree: z.literal(true),
    activeSubscriptions: z.number(),
    totalBatchesEvaluated: z.number(),
  }),
});

const evaluationResponseSchema = z.object({
  cookieFree: z.literal(true),
  evaluation: z.object({
    batchId: z.string(),
    cookieFree: z.literal(true),
    processedCount: z.number(),
    withinLatencyBudget: z.boolean(),
    triggeredPrompts: z.array(
      z.object({
        surveyId: z.string(),
        cookieFree: z.literal(true),
      })
    ),
  }),
});

function buildHeaders(tenantId: string, actorId: string, roles: string): HeadersInit {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-roles": roles,
  };
}

describe("r07-behavioral-event-trigger-bridge route", () => {
  test("registers a cookie-free subscription via POST and lists it via GET", async () => {
    const tenantId = "route-tenant-register";
    const postReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders(tenantId, "actor-1", "editor"),
      body: JSON.stringify({
        action: "register_subscription",
        eventName: "checkout.started",
        surveyId: "survey-checkout",
        attributePredicates: [{ key: "tier", operator: "eq", value: "enterprise" }],
        cooldownMs: 15_000,
        maxPromptsPerWindow: 2,
      }),
    });

    const postRes = await POST(postReq);
    expect(postRes.status).toBe(201);
    const created = subscriptionResponseSchema.parse(await postRes.json());
    expect(created.cookieFree).toBe(true);
    expect(created.subscription.surveyId).toBe("survey-checkout");

    const getReq = new Request(BASE_URL, {
      method: "GET",
      headers: buildHeaders(tenantId, "actor-2", "viewer"),
    });
    const getRes = await GET(getReq);
    expect(getRes.status).toBe(200);
    const listing = getResponseSchema.parse(await getRes.json());
    expect(listing.subscriptions).toHaveLength(1);
    expect(listing.metrics.activeSubscriptions).toBe(1);
  });

  test("evaluates an R07 behavioral event batch via POST", async () => {
    const tenantId = "route-tenant-eval";
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(tenantId, "actor-1", "admin"),
        body: JSON.stringify({
          action: "register_subscription",
          eventName: "report.exported",
          surveyId: "survey-export",
          cooldownMs: 5_000,
          maxPromptsPerWindow: 3,
        }),
      })
    );

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(tenantId, "actor-2", "viewer"),
        body: JSON.stringify({
          action: "evaluate_batch",
          receivedAtMs: 50_000,
          events: [
            {
              eventName: "report.exported",
              clientSessionId: "sess-route-1",
              occurredAtMs: 50_000,
              attributes: { format: "csv" },
            },
          ],
        }),
      })
    );

    expect(evalRes.status).toBe(200);
    const payload = evaluationResponseSchema.parse(await evalRes.json());
    expect(payload.evaluation.processedCount).toBe(1);
    expect(payload.evaluation.triggeredPrompts).toHaveLength(1);
    expect(payload.evaluation.triggeredPrompts[0]?.surveyId).toBe("survey-export");
    expect(payload.evaluation.withinLatencyBudget).toBe(true);
  });

  test("rejects invalid request bodies with 400", async () => {
    const res = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("route-tenant-invalid", "actor-1", "editor"),
        body: JSON.stringify({
          action: "register_subscription",
          eventName: "",
          surveyId: "survey-bad",
          cooldownMs: -10,
          maxPromptsPerWindow: 0,
        }),
      })
    );

    expect(res.status).toBe(400);
  });

  test("enforces ReBAC authorization and rejects viewer writes with 403", async () => {
    const res = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("route-tenant-rbac", "actor-viewer", "viewer"),
        body: JSON.stringify({
          action: "register_subscription",
          eventName: "dashboard.opened",
          surveyId: "survey-dash",
          cooldownMs: 1_000,
          maxPromptsPerWindow: 1,
        }),
      })
    );

    expect(res.status).toBe(403);
  });

  test("deletes a subscription for its tenant and blocks cross-tenant deletion with 404", async () => {
    const tenantId = "route-tenant-delete";
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders(tenantId, "actor-owner", "owner"),
        body: JSON.stringify({
          action: "register_subscription",
          eventName: "billing.viewed",
          surveyId: "survey-billing",
          cooldownMs: 10_000,
          maxPromptsPerWindow: 1,
        }),
      })
    );

    const created = subscriptionResponseSchema.parse(await createRes.json());
    const deleteUrl = `${BASE_URL}?subscriptionId=${encodeURIComponent(created.subscription.subscriptionId)}`;

    const crossTenantDelete = await DELETE(
      new Request(deleteUrl, {
        method: "DELETE",
        headers: buildHeaders("other-tenant", "actor-admin", "admin"),
      })
    );
    expect(crossTenantDelete.status).toBe(404);

    const ownTenantDelete = await DELETE(
      new Request(deleteUrl, {
        method: "DELETE",
        headers: buildHeaders(tenantId, "actor-owner", "owner"),
      })
    );
    expect(ownTenantDelete.status).toBe(200);
  });

  test("returns 401 when ReBAC actor headers are missing", async () => {
    const res = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(res.status).toBe(401);
  });
});
