import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test } from "vitest";
import { R22_F13_CLOUDEVENT_TYPE } from "../../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_schema";
import { getDefaultBridgeBundle, resetBridgeServiceForTest } from "../handlers";
import * as routeModule from "../route";

const ROUTE_URL = "https://fmgmake.local/api/v2/fmgmake/r03-cloudevents-durable-workflow-bridge";

function buildHeaders(actorId: string, tenantId: string, roles: string = "operator"): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

function buildEnqueuePayload(tenantId: string, idempotencyKey: string, eventId: string): object {
  return {
    action: "enqueue",
    tenantId,
    idempotencyKey,
    workflowTarget: "r03-survey-router",
    envelope: {
      specversion: "1.0",
      id: eventId,
      source: "/meridian/fmgmake/webhook",
      type: "com.meridian.fmgmake.workflow.triggered.v1",
      time: "2026-12-17T18:30:00.000Z",
      datacontenttype: "application/json",
      tenantid: tenantId,
      data: {
        workflow: "onboarding-sync",
      },
    },
  };
}

describe("R22-F13 route contract, [SES-1] ReBAC tenant isolation, and IDOR protection", () => {
  beforeEach(() => {
    resetBridgeServiceForTest();
  });

  test("exports ONLY GET and POST from Next.js App Router route.ts", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("rejects unauthenticated GET and POST requests with 401", async () => {
    const getRes = await routeModule.GET(new NextRequest(ROUTE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildEnqueuePayload("tenant_a", "idem_unauth", "evt_unauth")),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("enforces strict 403 IDOR denial across tenants on POST enqueue, GET list, GET by outboxId, and DLQ replay", async () => {
    // 1. Tenant A creates a valid outbox record
    const createRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_a", "tenant_a", "operator"),
        body: JSON.stringify(buildEnqueuePayload("tenant_a", "idem_a_1", "evt_a_1")),
      })
    );
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      record: { outboxId: string; status: string };
      emittedEvent: { type: string };
    };
    expect(createdBody.record.status).toBe("delivered");
    expect(createdBody.emittedEvent.type).toBe(R22_F13_CLOUDEVENT_TYPE);

    // 2. Tenant B attempts cross-tenant POST enqueue targeting Tenant A -> 403
    const crossPostRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_b", "tenant_b", "operator"),
        body: JSON.stringify(buildEnqueuePayload("tenant_a", "idem_idor_1", "evt_idor_1")),
      })
    );
    expect(crossPostRes.status).toBe(403);

    // 3. Tenant B attempts cross-tenant GET list for Tenant A -> 403
    const crossListRes = await routeModule.GET(
      new NextRequest(`${ROUTE_URL}?tenantId=tenant_a`, {
        method: "GET",
        headers: buildHeaders("actor_b", "tenant_b", "operator"),
      })
    );
    expect(crossListRes.status).toBe(403);

    // 4. Tenant B attempts IDOR GET lookup of Tenant A's outboxId -> 403
    const crossGetByIdRes = await routeModule.GET(
      new NextRequest(`${ROUTE_URL}?outboxId=${createdBody.record.outboxId}`, {
        method: "GET",
        headers: buildHeaders("actor_b", "tenant_b", "operator"),
      })
    );
    expect(crossGetByIdRes.status).toBe(403);

    // 5. Tenant B attempts IDOR replay_dlq on Tenant A's outboxId -> 403
    const crossReplayRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_b", "tenant_b", "admin"),
        body: JSON.stringify({
          action: "replay_dlq",
          tenantId: "tenant_b",
          outboxId: createdBody.record.outboxId,
        }),
      })
    );
    expect(crossReplayRes.status).toBe(403);
  });

  test("denies write actions for read-only ReBAC role with 403", async () => {
    const res = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("reader_1", "tenant_a", "workflow_reader"),
        body: JSON.stringify(buildEnqueuePayload("tenant_a", "idem_ro_1", "evt_ro_1")),
      })
    );
    expect(res.status).toBe(403);
  });

  test("returns 400 on invalid JSON or invalid CloudEvents v1.0 envelope", async () => {
    const badJsonRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_a", "tenant_a", "operator"),
        body: "{bad-json",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const badEnvelopeRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_a", "tenant_a", "operator"),
        body: JSON.stringify({
          action: "enqueue",
          tenantId: "tenant_a",
          idempotencyKey: "idem_bad_ce",
          workflowTarget: "r03-router",
          envelope: {
            specversion: "2.0",
            id: "evt_bad",
            source: "/bad",
            type: "bad",
            time: "invalid",
            datacontenttype: "application/json",
            tenantid: "tenant_a",
            data: {},
          },
        }),
      })
    );
    expect(badEnvelopeRes.status).toBe(400);
  });

  test("supports end-to-end [SES-2] fallback persistence and batch replay via HTTP route", async () => {
    const bundle = getDefaultBridgeBundle();
    bundle.transport.setAvailable(false);

    const fallbackRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_a", "tenant_a", "operator"),
        body: JSON.stringify(buildEnqueuePayload("tenant_a", "idem_http_fb", "evt_http_fb")),
      })
    );
    expect(fallbackRes.status).toBe(201);
    const fbBody = (await fallbackRes.json()) as {
      fallbackActivated: boolean;
      record: { status: string };
    };
    expect(fbBody.fallbackActivated).toBe(true);
    expect(fbBody.record.status).toBe("queued_fallback");

    bundle.transport.setAvailable(true);
    const replayRes = await routeModule.POST(
      new NextRequest(ROUTE_URL, {
        method: "POST",
        headers: buildHeaders("actor_a", "tenant_a", "operator"),
        body: JSON.stringify({
          action: "dispatch_batch",
          tenantId: "tenant_a",
          batchSize: 10,
          includeFallback: true,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      delivered: Array<{ outboxId: string }>;
    };
    expect(replayBody.delivered).toHaveLength(1);

    const listRes = await routeModule.GET(
      new NextRequest(`${ROUTE_URL}?tenantId=tenant_a`, {
        method: "GET",
        headers: buildHeaders("actor_a", "tenant_a", "workflow_reader"),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      counts: { delivered: number; queued_fallback: number };
      receipts: unknown[];
    };
    expect(listBody.counts.delivered).toBe(1);
    expect(listBody.counts.queued_fallback).toBe(0);
    expect(listBody.receipts).toHaveLength(1);
  });
});
