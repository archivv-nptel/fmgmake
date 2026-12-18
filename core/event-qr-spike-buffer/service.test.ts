import { describe, expect, test } from "vitest";
import { type BufferedSubmission, computeFnv1aReceiptToken, createEventQrSpikeBufferService } from "./index";

describe("EventQrSpikeBufferService", () => {
  test("absorbs high-volume QR burst, issues deterministic FNV-1a receipts, and tracks peakDepth", () => {
    const service = createEventQrSpikeBufferService();
    service.configureCampaign({
      tenantId: "tenant-conf",
      campaignId: "keynote-qr-2026",
      maxQueueDepth: 500,
      batchSize: 50,
      rateLimitPerSecond: 20_000,
      burstCapacity: 20_000,
      nowMs: 1_000,
    });

    const receipts = Array.from({ length: 120 }, (_, index) =>
      service.enqueueSubmission({
        tenantId: "tenant-conf",
        campaignId: "keynote-qr-2026",
        idempotencyKey: `idem-${String(index)}`,
        qrCodeId: "stage-main-qr",
        payload: { attendee: `user-${String(index)}` },
        submittedAtMs: 1_000,
      })
    );

    expect(receipts.every((receipt) => receipt.accepted)).toBe(true);
    expect(receipts[0]?.receiptToken).toBe(
      computeFnv1aReceiptToken("tenant-conf", "keynote-qr-2026", "idem-0", "stage-main-qr")
    );
    expect(receipts[0]?.receiptToken.startsWith("qrrcpt_")).toBe(true);

    const status = service.getStatus("tenant-conf", "keynote-qr-2026");
    expect(status.configured).toBe(true);
    expect(status.metrics.queued).toBe(120);
    expect(status.metrics.currentDepth).toBe(120);
    expect(status.metrics.peakDepth).toBe(120);
  });

  test("deduplicates repeat submissions by idempotencyKey without duplicating entries or burning tokens", () => {
    const service = createEventQrSpikeBufferService();
    service.configureCampaign({
      tenantId: "tenant-dedup",
      campaignId: "expo-booth",
      rateLimitPerSecond: 2,
      burstCapacity: 2,
      nowMs: 5_000,
    });

    const first = service.enqueueSubmission({
      tenantId: "tenant-dedup",
      campaignId: "expo-booth",
      idempotencyKey: "scan-001",
      qrCodeId: "booth-7",
      payload: { email: "a@example.com" },
      submittedAtMs: 5_000,
    });
    const duplicate = service.enqueueSubmission({
      tenantId: "tenant-dedup",
      campaignId: "expo-booth",
      idempotencyKey: "scan-001",
      qrCodeId: "booth-7",
      payload: { email: "a@example.com" },
      submittedAtMs: 5_010,
    });
    const secondUnique = service.enqueueSubmission({
      tenantId: "tenant-dedup",
      campaignId: "expo-booth",
      idempotencyKey: "scan-002",
      qrCodeId: "booth-7",
      payload: { email: "b@example.com" },
      submittedAtMs: 5_020,
    });

    expect(first.accepted).toBe(true);
    expect(first.deduplicated).toBe(false);
    expect(duplicate.accepted).toBe(true);
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.receiptToken).toBe(first.receiptToken);
    expect(duplicate.submissionId).toBe(first.submissionId);
    expect(secondUnique.accepted).toBe(true);

    const status = service.getStatus("tenant-dedup", "expo-booth");
    expect(status.metrics.queued).toBe(2);
    expect(status.metrics.deduplicated).toBe(1);
    expect(status.metrics.currentDepth).toBe(2);
  });

  test("enforces both token_bucket and sliding_window rate limits with retryAfterMs", () => {
    const service = createEventQrSpikeBufferService();
    service.configureCampaign({
      tenantId: "tenant-rl",
      campaignId: "sliding-camp",
      algorithm: "sliding_window",
      rateLimitPerSecond: 2,
      burstCapacity: 2,
      windowMs: 1_000,
      nowMs: 10_000,
    });

    const r1 = service.enqueueSubmission({
      tenantId: "tenant-rl",
      campaignId: "sliding-camp",
      idempotencyKey: "k1",
      qrCodeId: "qr1",
      payload: {},
      submittedAtMs: 10_000,
    });
    const r2 = service.enqueueSubmission({
      tenantId: "tenant-rl",
      campaignId: "sliding-camp",
      idempotencyKey: "k2",
      qrCodeId: "qr1",
      payload: {},
      submittedAtMs: 10_100,
    });
    const r3 = service.enqueueSubmission({
      tenantId: "tenant-rl",
      campaignId: "sliding-camp",
      idempotencyKey: "k3",
      qrCodeId: "qr1",
      payload: {},
      submittedAtMs: 10_200,
    });
    const r4 = service.enqueueSubmission({
      tenantId: "tenant-rl",
      campaignId: "sliding-camp",
      idempotencyKey: "k4",
      qrCodeId: "qr1",
      payload: {},
      submittedAtMs: 11_050,
    });

    expect(r1.accepted).toBe(true);
    expect(r2.accepted).toBe(true);
    expect(r3.accepted).toBe(false);
    expect(r3.rateLimited).toBe(true);
    expect(r3.retryAfterMs).toBeGreaterThan(0);
    expect(r4.accepted).toBe(true);

    const status = service.getStatus("tenant-rl", "sliding-camp");
    expect(status.metrics.rateLimited).toBe(1);
  });

  test("drains batches, routes failed upserts to retry and dead-letter queues, and requeues on retryFailed", async () => {
    let shouldFail = true;
    const flushedRecords: BufferedSubmission[] = [];
    const service = createEventQrSpikeBufferService((_tenantId, _campaignId, batch) => {
      if (shouldFail) {
        return {
          upsertedIds: [],
          failedItems: batch.map((item) => ({
            submissionId: item.id,
            reason: "postgres_connection_pool_exhausted",
          })),
        };
      }
      flushedRecords.push(...batch);
      return { upsertedIds: batch.map((item) => item.id) };
    });

    service.configureCampaign({
      tenantId: "tenant-dlq",
      campaignId: "arena-drop",
      batchSize: 2,
      maxRetries: 2,
      nowMs: 20_000,
    });

    Array.from({ length: 2 }, (_, index) =>
      service.enqueueSubmission({
        tenantId: "tenant-dlq",
        campaignId: "arena-drop",
        idempotencyKey: `drop-${String(index)}`,
        qrCodeId: "jumbotron",
        payload: { seat: index },
        submittedAtMs: 20_000,
      })
    );

    const firstFlush = await service.flushBatch({
      tenantId: "tenant-dlq",
      campaignId: "arena-drop",
      nowMs: 20_100,
    });
    expect(firstFlush.retried).toBe(2);
    expect(firstFlush.deadLettered).toBe(0);

    const requeue1 = service.retryFailed({
      tenantId: "tenant-dlq",
      campaignId: "arena-drop",
      nowMs: 20_200,
    });
    expect(requeue1.requeuedCount).toBe(2);

    const secondFlush = await service.flushBatch({
      tenantId: "tenant-dlq",
      campaignId: "arena-drop",
      nowMs: 20_300,
    });
    expect(secondFlush.deadLettered).toBe(2);

    shouldFail = false;
    const requeueDlq = service.retryFailed({
      tenantId: "tenant-dlq",
      campaignId: "arena-drop",
      includeDeadLetter: true,
      nowMs: 20_400,
    });
    expect(requeueDlq.requeuedCount).toBe(2);

    const finalFlush = await service.flushBatch({
      tenantId: "tenant-dlq",
      campaignId: "arena-drop",
      nowMs: 20_500,
    });
    expect(finalFlush.flushed).toBe(2);
    expect(flushedRecords.length).toBe(2);

    const status = service.getStatus("tenant-dlq", "arena-drop");
    expect(status.metrics.flushed).toBe(2);
    expect(status.metrics.retried).toBe(2);
    expect(status.metrics.deadLettered).toBe(2);
    expect(status.metrics.currentDepth).toBe(0);
    expect(status.metrics.deadLetterDepth).toBe(0);
  });

  test("enforces strict tenant isolation even when campaignId and idempotencyKey collide", () => {
    const service = createEventQrSpikeBufferService();
    const receiptA = service.enqueueSubmission({
      tenantId: "tenant-alpha",
      campaignId: "shared-camp",
      idempotencyKey: "same-key",
      qrCodeId: "qr-1",
      payload: { org: "alpha" },
      submittedAtMs: 30_000,
    });
    const receiptB = service.enqueueSubmission({
      tenantId: "tenant-beta",
      campaignId: "shared-camp",
      idempotencyKey: "same-key",
      qrCodeId: "qr-1",
      payload: { org: "beta" },
      submittedAtMs: 30_000,
    });

    expect(receiptA.deduplicated).toBe(false);
    expect(receiptB.deduplicated).toBe(false);
    expect(receiptA.receiptToken).not.toBe(receiptB.receiptToken);

    const statusAlpha = service.getStatus("tenant-alpha", "shared-camp");
    const statusBeta = service.getStatus("tenant-beta", "shared-camp");
    expect(statusAlpha.metrics.queued).toBe(1);
    expect(statusBeta.metrics.queued).toBe(1);
    expect(statusAlpha.recentReceipts[0]?.receiptToken).toBe(receiptA.receiptToken);
    expect(statusBeta.recentReceipts[0]?.receiptToken).toBe(receiptB.receiptToken);
  });

  test("enforces bounded maxQueueDepth without dropping already-queued submissions", () => {
    const service = createEventQrSpikeBufferService();
    service.configureCampaign({
      tenantId: "tenant-cap",
      campaignId: "small-cap",
      maxQueueDepth: 2,
      rateLimitPerSecond: 100,
      burstCapacity: 100,
      nowMs: 40_000,
    });

    const first = service.enqueueSubmission({
      tenantId: "tenant-cap",
      campaignId: "small-cap",
      idempotencyKey: "c1",
      qrCodeId: "qr-cap",
      payload: {},
      submittedAtMs: 40_000,
    });
    const second = service.enqueueSubmission({
      tenantId: "tenant-cap",
      campaignId: "small-cap",
      idempotencyKey: "c2",
      qrCodeId: "qr-cap",
      payload: {},
      submittedAtMs: 40_000,
    });
    const overflow = service.enqueueSubmission({
      tenantId: "tenant-cap",
      campaignId: "small-cap",
      idempotencyKey: "c3",
      qrCodeId: "qr-cap",
      payload: {},
      submittedAtMs: 40_000,
    });

    expect(first.accepted).toBe(true);
    expect(second.accepted).toBe(true);
    expect(overflow.accepted).toBe(false);
    expect(overflow.queueFull).toBe(true);
    expect(overflow.queueDepth).toBe(2);
  });
});
