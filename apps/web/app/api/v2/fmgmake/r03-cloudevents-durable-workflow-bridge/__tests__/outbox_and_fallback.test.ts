import { describe, expect, test } from "vitest";
import {
  InMemoryCloudeventsOutboxStore,
  InMemoryR03WorkflowBusTransport,
} from "../../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_adapter";
import {
  type CloudEventV1Envelope,
  R22_F13_CLOUDEVENT_TYPE,
  R22_F13_ENQUEUE_SLA_MS,
  R22_F13_OUTBOX_TABLE,
} from "../../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_schema";
import {
  R03CloudEventsWorkflowBridgeService,
  type RebacActorContext,
} from "../../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_service";

function makeEnvelope(tenantId: string, id: string): CloudEventV1Envelope {
  return {
    specversion: "1.0",
    id,
    source: "/meridian/fmgmake/survey-engine",
    type: "com.meridian.fmgmake.survey.completed.v1",
    time: "2026-12-17T18:10:00.000Z",
    datacontenttype: "application/json",
    tenantid: tenantId,
    correlationid: `corr_${id}`,
    data: {
      surveyId: "srv_100",
      score: 9,
    },
  };
}

describe("R22-F13 transactional outbox, backoff, DLQ, and [SES-2] graceful fallback", () => {
  const actor: RebacActorContext = {
    actorId: "svc_bridge",
    tenantId: "tenant_alpha",
    roles: ["operator"],
  };

  test("enqueues atomically with idempotency deduplication, <50ms SLA tracking, and delivery receipt", async () => {
    const store = new InMemoryCloudeventsOutboxStore();
    const transport = new InMemoryR03WorkflowBusTransport();
    const emitted: CloudEventV1Envelope[] = [];
    const service = new R03CloudEventsWorkflowBridgeService({
      store,
      transport,
      onEmitCloudEvent: (event) => emitted.push(event),
    });

    const first = await service.enqueueEvent(actor, {
      action: "enqueue",
      tenantId: "tenant_alpha",
      idempotencyKey: "idem_key_001",
      workflowTarget: "survey-response-sync",
      envelope: makeEnvelope("tenant_alpha", "evt_001"),
    });

    expect(first.deduplicated).toBe(false);
    expect(first.fallbackActivated).toBe(false);
    expect(first.outboxTable).toBe(R22_F13_OUTBOX_TABLE);
    expect(first.slaTargetMs).toBe(R22_F13_ENQUEUE_SLA_MS);
    expect(first.enqueueLatencyMs).toBeLessThan(R22_F13_ENQUEUE_SLA_MS);
    expect(first.slaMet).toBe(true);
    expect(first.record.status).toBe("delivered");
    expect(first.receipt).not.toBeNull();
    expect(first.receipt?.outboxId).toBe(first.record.outboxId);
    expect(first.receipt?.busResponseStatus).toBe(202);
    expect(first.emittedEvent.type).toBe(R22_F13_CLOUDEVENT_TYPE);

    const duplicate = await service.enqueueEvent(actor, {
      action: "enqueue",
      tenantId: "tenant_alpha",
      idempotencyKey: "idem_key_001",
      workflowTarget: "survey-response-sync",
      envelope: makeEnvelope("tenant_alpha", "evt_001_retry"),
    });

    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.record.outboxId).toBe(first.record.outboxId);
    expect(duplicate.receipt?.receiptId).toBe(first.receipt?.receiptId);
    expect(transport.getDispatchedEvents()).toHaveLength(1);
    expect(emitted).toHaveLength(2);
  });

  test("persists to durable queued_fallback when R03 bus is offline and replays without loss on recovery", async () => {
    const store = new InMemoryCloudeventsOutboxStore();
    const transport = new InMemoryR03WorkflowBusTransport();
    transport.setAvailable(false);

    const service = new R03CloudEventsWorkflowBridgeService({ store, transport });

    const enqueued = await service.enqueueEvent(actor, {
      action: "enqueue",
      tenantId: "tenant_alpha",
      idempotencyKey: "idem_fallback_001",
      workflowTarget: "n8n-crm-bridge",
      envelope: makeEnvelope("tenant_alpha", "evt_fallback_1"),
    });

    expect(enqueued.fallbackActivated).toBe(true);
    expect(enqueued.record.status).toBe("queued_fallback");
    expect(enqueued.receipt).toBeNull();
    expect(transport.getDispatchedEvents()).toHaveLength(0);

    // Bus recovers and outbox poller replays queued_fallback entries
    transport.setAvailable(true);
    const batch = await service.dispatchPendingBatch(actor, {
      action: "dispatch_batch",
      tenantId: "tenant_alpha",
      batchSize: 10,
      includeFallback: true,
    });

    expect(batch.busAvailable).toBe(true);
    expect(batch.processedCount).toBe(1);
    expect(batch.delivered).toHaveLength(1);
    expect(batch.delivered[0]?.outboxId).toBe(enqueued.record.outboxId);
    expect(transport.getDispatchedEvents()).toHaveLength(1);

    const fetched = await service.getOutboxRecord(actor, enqueued.record.outboxId);
    expect(fetched.record.status).toBe("delivered");
    expect(fetched.receipt?.receiptId).toBe(batch.delivered[0]?.receiptId);
  });

  test("tracks exponential backoff retries, transitions to DLQ after maxAttempts, and replays DLQ", async () => {
    let clockMs = Date.parse("2026-12-17T18:20:00.000Z");
    const store = new InMemoryCloudeventsOutboxStore();
    const transport = new InMemoryR03WorkflowBusTransport();
    transport.setFailureRule({
      failCount: 3,
      statusCode: 503,
      retryable: true,
      errorMessage: "Upstream n8n worker overloaded",
    });

    const service = new R03CloudEventsWorkflowBridgeService({
      store,
      transport,
      now: () => new Date(clockMs),
    });

    const initial = await service.enqueueEvent(actor, {
      action: "enqueue",
      tenantId: "tenant_alpha",
      idempotencyKey: "idem_dlq_001",
      workflowTarget: "n8n-heavy-job",
      envelope: makeEnvelope("tenant_alpha", "evt_dlq_1"),
      maxAttempts: 3,
      baseBackoffMs: 1_000,
    });

    // Attempt 1 failed -> retrying with 1000ms backoff
    expect(initial.record.status).toBe("retrying");
    expect(initial.record.attempts).toBe(1);
    expect(initial.record.nextRetryAt).toBe(new Date(clockMs + 1_000).toISOString());

    // Advance 1s -> Attempt 2 fails -> retrying with 2000ms backoff
    clockMs += 1_000;
    const batch2 = await service.dispatchPendingBatch(actor, {
      action: "dispatch_batch",
      tenantId: "tenant_alpha",
      batchSize: 10,
      includeFallback: true,
    });
    expect(batch2.retried).toHaveLength(1);
    expect(batch2.retried[0]?.attempts).toBe(2);
    expect(batch2.retried[0]?.nextRetryAt).toBe(new Date(clockMs + 2_000).toISOString());

    // Advance 2s -> Attempt 3 fails -> reaches maxAttempts (3) -> dead_letter
    clockMs += 2_000;
    const batch3 = await service.dispatchPendingBatch(actor, {
      action: "dispatch_batch",
      tenantId: "tenant_alpha",
      batchSize: 10,
      includeFallback: true,
    });
    expect(batch3.deadLettered).toHaveLength(1);
    expect(batch3.deadLettered[0]?.status).toBe("dead_letter");
    expect(batch3.deadLettered[0]?.attempts).toBe(3);
    expect(batch3.deadLettered[0]?.deadLetteredAt).toBeDefined();

    // Replay DLQ now that failure budget (3) is exhausted and bus succeeds
    clockMs += 5_000;
    const replayed = await service.replayDeadLetter(actor, {
      action: "replay_dlq",
      tenantId: "tenant_alpha",
      outboxId: initial.record.outboxId,
      immediateDispatch: true,
    });
    expect(replayed.record.status).toBe("delivered");
    expect(replayed.receipt).not.toBeNull();
    expect(replayed.emittedEvent.type).toBe(R22_F13_CLOUDEVENT_TYPE);
  });
});
