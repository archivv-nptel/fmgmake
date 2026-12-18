import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  FEATURE_ID,
  WebhookR03AutomationService,
  computeBackoffDelayMs,
  signWebhookPayload,
  validateSsrfSafeUrl,
} from "./index";
import type { ActorContext } from "./index";

const tenantAActor: ActorContext = {
  actorId: "actor-a",
  tenantId: "tenant-a",
  roles: ["admin"],
};

const tenantBActor: ActorContext = {
  actorId: "actor-b",
  tenantId: "tenant-b",
  roles: ["admin"],
};

describe("WebhookR03AutomationService (R22-F08)", () => {
  let service: WebhookR03AutomationService;

  beforeEach(() => {
    service = new WebhookR03AutomationService();
  });

  test("rejects non-HTTPS, localhost, and private IP SSRF target URLs", () => {
    const blockedUrls = [
      "http://hooks.example.com/r03",
      "https://localhost/r03",
      "https://127.0.0.1/r03",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.8/internal",
      "https://192.168.1.42/hook",
      "https://[::1]/hook",
    ];

    for (const url of blockedUrls) {
      const check = validateSsrfSafeUrl(url);
      expect(check.valid).toBe(false);

      const result = service.registerWebhook(tenantAActor, {
        targetUrl: url,
        eventTypes: [CLOUD_EVENT_TYPE],
        signingSecret: "super-secret-key-01",
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.code).toBe("SSRF_URL_REJECTED");
      }
    }
  });

  test("registers an HTTPS webhook and dispatches a deterministically signed CloudEvent within cold-start SLA", () => {
    const registered = service.registerWebhook(tenantAActor, {
      targetUrl: "https://hooks.partner.example/r03-trigger",
      eventTypes: [CLOUD_EVENT_TYPE],
      signingSecret: "meridian-signing-secret",
      maxRetries: 4,
    });
    expect(registered.ok).toBe(true);
    if (!registered.ok) {
      return;
    }

    const dispatched = service.dispatchTrigger(tenantAActor, {
      webhookId: registered.data.webhookId,
      idempotencyKey: "idem-001",
      payload: { orderId: "ord-99", priority: 1, urgent: true },
      coldStartMs: 11,
    });
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) {
      return;
    }

    expect(dispatched.data.deduplicated).toBe(false);
    expect(dispatched.data.delivery.status).toBe("delivered");
    expect(dispatched.data.delivery.slaBreached).toBe(false);
    expect(dispatched.data.delivery.event.type).toBe(CLOUD_EVENT_TYPE);
    expect(dispatched.data.delivery.signature.startsWith("fnv1a-hmac-v1=")).toBe(true);

    const sigA = signWebhookPayload("secret-1", "payload-abc");
    const sigB = signWebhookPayload("secret-1", "payload-abc");
    const sigC = signWebhookPayload("secret-2", "payload-abc");
    expect(sigA).toBe(sigB);
    expect(sigA).not.toBe(sigC);
  });

  test("deduplicates repeated dispatches sharing the same Idempotency-Key", () => {
    const registered = service.registerWebhook(tenantAActor, {
      targetUrl: "https://hooks.partner.example/dedupe",
      eventTypes: [CLOUD_EVENT_TYPE],
      signingSecret: "dedupe-secret-key",
    });
    expect(registered.ok).toBe(true);
    if (!registered.ok) {
      return;
    }

    const first = service.dispatchTrigger(tenantAActor, {
      webhookId: registered.data.webhookId,
      idempotencyKey: "idem-repeat-1",
      payload: { job: "sync-r03" },
    });
    const second = service.dispatchTrigger(tenantAActor, {
      webhookId: registered.data.webhookId,
      idempotencyKey: "idem-repeat-1",
      payload: { job: "sync-r03" },
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.data.deduplicated).toBe(false);
      expect(second.data.deduplicated).toBe(true);
      expect(second.data.delivery.deliveryId).toBe(first.data.delivery.deliveryId);
    }

    const snapshot = service.getSnapshot(tenantAActor);
    expect(snapshot.deliveries).toHaveLength(1);
    expect(snapshot.featureId).toBe(FEATURE_ID);
    expect(snapshot.contractTier).toBe(CONTRACT_TIER);
  });

  test("enforces SES-1 ReBAC cross-tenant isolation on dispatch, delete, and snapshot", () => {
    const registered = service.registerWebhook(tenantAActor, {
      targetUrl: "https://hooks.partner.example/tenant-a",
      eventTypes: [CLOUD_EVENT_TYPE],
      signingSecret: "tenant-a-secret-key",
    });
    expect(registered.ok).toBe(true);
    if (!registered.ok) {
      return;
    }

    const crossDispatch = service.dispatchTrigger(tenantBActor, {
      webhookId: registered.data.webhookId,
      idempotencyKey: "idem-idor-1",
      payload: { attempt: "cross-tenant" },
    });
    expect(crossDispatch.ok).toBe(false);
    if (!crossDispatch.ok) {
      expect(crossDispatch.status).toBe(403);
      expect(crossDispatch.code).toBe("FORBIDDEN_CROSS_TENANT");
    }

    const crossDelete = service.deleteWebhook(tenantBActor, registered.data.webhookId);
    expect(crossDelete.ok).toBe(false);
    if (!crossDelete.ok) {
      expect(crossDelete.status).toBe(403);
    }

    const tenantBSnapshot = service.getSnapshot(tenantBActor);
    expect(tenantBSnapshot.subscriptions).toHaveLength(0);
  });

  test("tracks exponential backoff retries and pushes exhausted failures to DLQ", () => {
    expect(computeBackoffDelayMs(1)).toBe(250);
    expect(computeBackoffDelayMs(2)).toBe(500);
    expect(computeBackoffDelayMs(3)).toBe(1000);

    const registered = service.registerWebhook(tenantAActor, {
      targetUrl: "https://hooks.partner.example/flaky",
      eventTypes: [CLOUD_EVENT_TYPE],
      signingSecret: "flaky-secret-key",
      maxRetries: 3,
    });
    expect(registered.ok).toBe(true);
    if (!registered.ok) {
      return;
    }

    const failed = service.dispatchTrigger(tenantAActor, {
      webhookId: registered.data.webhookId,
      idempotencyKey: "idem-fail-1",
      payload: { batch: 7 },
      simulateFailure: true,
      coldStartMs: 24,
    });
    expect(failed.ok).toBe(true);
    if (!failed.ok) {
      return;
    }

    expect(failed.data.delivery.status).toBe("failed");
    expect(failed.data.delivery.attempts).toBe(3);
    expect(failed.data.delivery.nextRetryDelayMs).toBe(1000);
    expect(failed.data.delivery.slaBreached).toBe(true);

    const snapshot = service.getSnapshot(tenantAActor);
    expect(snapshot.dlq).toHaveLength(1);
    expect(snapshot.dlqStats.totalBuffered).toBe(1);
  });

  test("buffers outbound R03 triggers into DLQ during SES-2 degraded fallback mode", () => {
    const registered = service.registerWebhook(tenantAActor, {
      targetUrl: "https://hooks.partner.example/degraded",
      eventTypes: [CLOUD_EVENT_TYPE],
      signingSecret: "degraded-secret-key",
    });
    expect(registered.ok).toBe(true);
    if (!registered.ok) {
      return;
    }

    const modeState = service.setDegradedMode(true);
    expect(modeState.degradedMode).toBe(true);

    const buffered = service.dispatchTrigger(tenantAActor, {
      webhookId: registered.data.webhookId,
      idempotencyKey: "idem-degraded-1",
      payload: { trigger: "r03-scheduled" },
    });
    expect(buffered.ok).toBe(true);
    if (!buffered.ok) {
      return;
    }

    expect(buffered.data.delivery.status).toBe("dlq_buffered");
    expect(buffered.data.delivery.degradedBuffered).toBe(true);
    expect(buffered.data.delivery.attempts).toBe(0);

    const snapshot = service.getSnapshot(tenantAActor);
    expect(snapshot.degradedMode).toBe(true);
    expect(snapshot.dlq).toHaveLength(1);
    expect(snapshot.dlq[0]?.reason).toBe("SES-2_DEGRADED_FALLBACK");
    expect(snapshot.dlqStats.replayableCount).toBe(1);
  });
});
