import { beforeEach, describe, expect, test } from "vitest";
import { CLOUD_EVENT_TYPE, FEATURE_ID, defaultWebhookService } from "../../../../../../../core/webhook/index";
import type {
  DispatchTriggerOutput,
  WebhookStateSnapshot,
  WebhookSubscription,
} from "../../../../../../../core/webhook/index";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://api.meridian.test/api/v2/fmgmake/webhook-r03-trigger-automation";

interface ErrorResponseBody {
  readonly code: string;
  readonly message: string;
}

interface RegisterResponseBody {
  readonly subscription: WebhookSubscription;
}

interface DegradedResponseBody {
  readonly degradedMode: boolean;
}

interface DeleteResponseBody {
  readonly deleted: boolean;
  readonly webhookId: string;
}

function authHeaders(tenantId: string, actorId: string, extra?: Readonly<Record<string, string>>): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": "automation_admin",
  });
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      headers.set(key, value);
    }
  }
  return headers;
}

async function registerPartnerWebhook(tenantId: string, actorId: string): Promise<WebhookSubscription> {
  const response = await POST(
    new Request(BASE_URL, {
      method: "POST",
      headers: authHeaders(tenantId, actorId),
      body: JSON.stringify({
        action: "register_webhook",
        targetUrl: "https://hooks.partner.example/r03",
        eventTypes: [CLOUD_EVENT_TYPE],
        signingSecret: "partner-secret-0123",
        maxRetries: 3,
      }),
    })
  );
  expect(response.status).toBe(201);
  const body: RegisterResponseBody = await response.json();
  return body.subscription;
}

describe("R22-F08 webhook-r03-trigger-automation route", () => {
  beforeEach(() => {
    defaultWebhookService.reset();
  });

  test("returns 401 when ReBAC auth headers are missing", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_degraded_mode", enabled: true }),
      })
    );
    expect(postRes.status).toBe(401);

    const deleteRes = await DELETE(new Request(`${BASE_URL}?webhookId=whk_000001`, { method: "DELETE" }));
    expect(deleteRes.status).toBe(401);
  });

  test("returns 400 on SSRF localhost/private IP URLs and invalid payloads", async () => {
    const ssrfRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "register_webhook",
          targetUrl: "https://127.0.0.1/internal-admin",
          eventTypes: [CLOUD_EVENT_TYPE],
          signingSecret: "secret-key-1234",
        }),
      })
    );
    expect(ssrfRes.status).toBe(400);
    const ssrfBody: ErrorResponseBody = await ssrfRes.json();
    expect(ssrfBody.code).toBe("SSRF_URL_REJECTED");

    const invalidRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({
          action: "register_webhook",
          targetUrl: "https://hooks.partner.example/ok",
          eventTypes: [],
          signingSecret: "short",
        }),
      })
    );
    expect(invalidRes.status).toBe(400);
    const invalidBody: ErrorResponseBody = await invalidRes.json();
    expect(invalidBody.code).toBe("VALIDATION_ERROR");
  });

  test("dispatches signed R03 trigger with Idempotency-Key deduplication", async () => {
    const sub = await registerPartnerWebhook("tenant-a", "actor-a");

    const firstRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-a", {
          "Idempotency-Key": "route-idem-001",
        }),
        body: JSON.stringify({
          action: "dispatch_trigger",
          webhookId: sub.webhookId,
          payload: { workflow: "r03", step: 1 },
          coldStartMs: 8,
        }),
      })
    );
    expect(firstRes.status).toBe(201);
    const firstBody: DispatchTriggerOutput = await firstRes.json();
    expect(firstBody.deduplicated).toBe(false);
    expect(firstBody.delivery.signature.startsWith("fnv1a-hmac-v1=")).toBe(true);
    expect(firstBody.delivery.slaBreached).toBe(false);

    const replayRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-a", {
          "Idempotency-Key": "route-idem-001",
        }),
        body: JSON.stringify({
          action: "dispatch_trigger",
          webhookId: sub.webhookId,
          payload: { workflow: "r03", step: 1 },
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody: DispatchTriggerOutput = await replayRes.json();
    expect(replayBody.deduplicated).toBe(true);
    expect(replayBody.delivery.deliveryId).toBe(firstBody.delivery.deliveryId);
  });

  test("returns 403 on cross-tenant IDOR dispatch and delete attempts", async () => {
    const sub = await registerPartnerWebhook("tenant-a", "actor-a");

    const idorDispatch = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-b", "actor-b", {
          "Idempotency-Key": "idor-idem-1",
        }),
        body: JSON.stringify({
          action: "dispatch_trigger",
          webhookId: sub.webhookId,
          payload: { exploit: true },
        }),
      })
    );
    expect(idorDispatch.status).toBe(403);
    const dispatchErr: ErrorResponseBody = await idorDispatch.json();
    expect(dispatchErr.code).toBe("FORBIDDEN_CROSS_TENANT");

    const idorDelete = await DELETE(
      new Request(`${BASE_URL}?webhookId=${sub.webhookId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-b", "actor-b"),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("executes SES-2 degraded mode DLQ fallback drill and exposes DLQ stats on GET", async () => {
    const sub = await registerPartnerWebhook("tenant-a", "actor-a");

    const modeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-a"),
        body: JSON.stringify({ action: "set_degraded_mode", enabled: true }),
      })
    );
    expect(modeRes.status).toBe(200);
    const modeBody: DegradedResponseBody = await modeRes.json();
    expect(modeBody.degradedMode).toBe(true);

    const dispatchRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-a", {
          "Idempotency-Key": "degraded-idem-1",
        }),
        body: JSON.stringify({
          action: "dispatch_trigger",
          webhookId: sub.webhookId,
          payload: { job: "r03-nightly" },
        }),
      })
    );
    expect(dispatchRes.status).toBe(201);
    const dispatchBody: DispatchTriggerOutput = await dispatchRes.json();
    expect(dispatchBody.delivery.status).toBe("dlq_buffered");
    expect(dispatchBody.delivery.degradedBuffered).toBe(true);

    const getRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-a", "actor-a"),
      })
    );
    expect(getRes.status).toBe(200);
    const snapshot: WebhookStateSnapshot = await getRes.json();
    expect(snapshot.featureId).toBe(FEATURE_ID);
    expect(snapshot.subscriptions).toHaveLength(1);
    expect(snapshot.deliveries).toHaveLength(1);
    expect(snapshot.dlq).toHaveLength(1);
    expect(snapshot.dlqStats.totalBuffered).toBe(1);
    expect(snapshot.dlqStats.degradedMode).toBe(true);
  });

  test("deletes webhook by webhookId for owning tenant", async () => {
    const sub = await registerPartnerWebhook("tenant-a", "actor-a");

    const delRes = await DELETE(
      new Request(`${BASE_URL}?webhookId=${sub.webhookId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-a", "actor-a"),
      })
    );
    expect(delRes.status).toBe(200);
    const delBody: DeleteResponseBody = await delRes.json();
    expect(delBody.deleted).toBe(true);
    expect(delBody.webhookId).toBe(sub.webhookId);

    const getRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-a", "actor-a"),
      })
    );
    const snapshot: WebhookStateSnapshot = await getRes.json();
    expect(snapshot.subscriptions).toHaveLength(0);
  });
});
