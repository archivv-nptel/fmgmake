import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultEventQrSpikeBufferService } from "../../../../../../../core/event-qr-spike-buffer";
import { GET, POST } from "./route";

const ROUTE_URL = "https://example.test/api/v2/fmgmake/high-volume-event-qr-spike-buffer";

function makePostRequest(body: unknown): Request {
  return new Request(ROUTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("high-volume-event-qr-spike-buffer route", () => {
  beforeEach(() => {
    resetDefaultEventQrSpikeBufferService();
  });

  test("POST configure_campaign and GET status return campaign config and metrics", async () => {
    const configureResponse = await POST(
      makePostRequest({
        action: "configure_campaign",
        tenantId: "tenant-1",
        campaignId: "summit-main",
        maxQueueDepth: 5_000,
        batchSize: 100,
        rateLimitPerSecond: 20_000,
        burstCapacity: 20_000,
        nowMs: 1_000,
      })
    );

    expect(configureResponse.status).toBe(200);
    const configureJson = (await configureResponse.json()) as {
      ok: boolean;
      data: { batchSize: number; maxQueueDepth: number };
    };
    expect(configureJson.ok).toBe(true);
    expect(configureJson.data.batchSize).toBe(100);
    expect(configureJson.data.maxQueueDepth).toBe(5_000);

    const statusResponse = await GET(new Request(`${ROUTE_URL}?tenantId=tenant-1&campaignId=summit-main`));
    expect(statusResponse.status).toBe(200);
    const statusJson = (await statusResponse.json()) as {
      ok: boolean;
      data: { configured: boolean; metrics: { queued: number; peakDepth: number } };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.data.configured).toBe(true);
    expect(statusJson.data.metrics.queued).toBe(0);
    expect(statusJson.data.metrics.peakDepth).toBe(0);
  });

  test("POST enqueue_submission issues FNV-1a receipt and deduplicates repeat idempotencyKey", async () => {
    const firstRes = await POST(
      makePostRequest({
        action: "enqueue_submission",
        tenantId: "tenant-2",
        campaignId: "concert-qr",
        idempotencyKey: "idem-abc",
        qrCodeId: "gate-a",
        payload: { ticket: "VIP-1" },
        submittedAtMs: 2_000,
      })
    );
    expect(firstRes.status).toBe(202);
    const firstJson = (await firstRes.json()) as {
      ok: boolean;
      data: { receiptToken: string; deduplicated: boolean };
    };
    expect(firstJson.ok).toBe(true);
    expect(firstJson.data.receiptToken.startsWith("qrrcpt_")).toBe(true);
    expect(firstJson.data.deduplicated).toBe(false);

    const dupRes = await POST(
      makePostRequest({
        action: "enqueue_submission",
        tenantId: "tenant-2",
        campaignId: "concert-qr",
        idempotencyKey: "idem-abc",
        qrCodeId: "gate-a",
        payload: { ticket: "VIP-1" },
        submittedAtMs: 2_010,
      })
    );
    expect(dupRes.status).toBe(202);
    const dupJson = (await dupRes.json()) as {
      ok: boolean;
      data: { receiptToken: string; deduplicated: boolean };
    };
    expect(dupJson.data.deduplicated).toBe(true);
    expect(dupJson.data.receiptToken).toBe(firstJson.data.receiptToken);
  });

  test("POST enqueue_submission returns 429 when rate limit is exceeded", async () => {
    await POST(
      makePostRequest({
        action: "configure_campaign",
        tenantId: "tenant-3",
        campaignId: "limited-qr",
        rateLimitPerSecond: 1,
        burstCapacity: 1,
        nowMs: 3_000,
      })
    );

    const first = await POST(
      makePostRequest({
        action: "enqueue_submission",
        tenantId: "tenant-3",
        campaignId: "limited-qr",
        idempotencyKey: "k-1",
        qrCodeId: "qr-a",
        payload: {},
        submittedAtMs: 3_000,
      })
    );
    expect(first.status).toBe(202);

    const limited = await POST(
      makePostRequest({
        action: "enqueue_submission",
        tenantId: "tenant-3",
        campaignId: "limited-qr",
        idempotencyKey: "k-2",
        qrCodeId: "qr-a",
        payload: {},
        submittedAtMs: 3_050,
      })
    );
    expect(limited.status).toBe(429);
    const limitedJson = (await limited.json()) as {
      ok: boolean;
      data: { rateLimited: boolean; retryAfterMs: number };
    };
    expect(limitedJson.ok).toBe(false);
    expect(limitedJson.data.rateLimited).toBe(true);
    expect(limitedJson.data.retryAfterMs).toBeGreaterThan(0);
  });

  test("POST flush_batch and retry_failed handle failed upserts and successful drain", async () => {
    await POST(
      makePostRequest({
        action: "configure_campaign",
        tenantId: "tenant-4",
        campaignId: "drain-test",
        batchSize: 10,
        maxRetries: 2,
        nowMs: 4_000,
      })
    );

    await POST(
      makePostRequest({
        action: "enqueue_submission",
        tenantId: "tenant-4",
        campaignId: "drain-test",
        idempotencyKey: "d-1",
        qrCodeId: "qr-d",
        payload: { vote: "yes" },
        submittedAtMs: 4_000,
      })
    );

    const failedFlush = await POST(
      makePostRequest({
        action: "flush_batch",
        tenantId: "tenant-4",
        campaignId: "drain-test",
        simulateFailure: true,
        failureReason: "db_timeout",
        nowMs: 4_100,
      })
    );
    expect(failedFlush.status).toBe(200);
    const failedJson = (await failedFlush.json()) as {
      data: { retried: number; flushed: number };
    };
    expect(failedJson.data.retried).toBe(1);
    expect(failedJson.data.flushed).toBe(0);

    const retryRes = await POST(
      makePostRequest({
        action: "retry_failed",
        tenantId: "tenant-4",
        campaignId: "drain-test",
        nowMs: 4_200,
      })
    );
    expect(retryRes.status).toBe(200);
    const retryJson = (await retryRes.json()) as { data: { requeuedCount: number } };
    expect(retryJson.data.requeuedCount).toBe(1);

    const okFlush = await POST(
      makePostRequest({
        action: "flush_batch",
        tenantId: "tenant-4",
        campaignId: "drain-test",
        nowMs: 4_300,
      })
    );
    expect(okFlush.status).toBe(200);
    const okJson = (await okFlush.json()) as { data: { flushed: number } };
    expect(okJson.data.flushed).toBe(1);
  });

  test("GET enforces tenant isolation and rejects missing query parameters with 400", async () => {
    await POST(
      makePostRequest({
        action: "enqueue_submission",
        tenantId: "tenant-x",
        campaignId: "shared",
        idempotencyKey: "only-x",
        qrCodeId: "qr-x",
        payload: {},
        submittedAtMs: 5_000,
      })
    );

    const tenantYRes = await GET(new Request(`${ROUTE_URL}?tenantId=tenant-y&campaignId=shared`));
    expect(tenantYRes.status).toBe(200);
    const tenantYJson = (await tenantYRes.json()) as {
      data: { configured: boolean; metrics: { queued: number } };
    };
    expect(tenantYJson.data.configured).toBe(false);
    expect(tenantYJson.data.metrics.queued).toBe(0);

    const missingParamsRes = await GET(new Request(`${ROUTE_URL}?tenantId=tenant-x`));
    expect(missingParamsRes.status).toBe(400);
  });

  test("POST rejects invalid JSON and unsupported actions with 400", async () => {
    const invalidJsonRes = await POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const badActionRes = await POST(
      makePostRequest({
        action: "drop_database",
        tenantId: "tenant-1",
        campaignId: "c-1",
      })
    );
    expect(badActionRes.status).toBe(400);
  });
});
