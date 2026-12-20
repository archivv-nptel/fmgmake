import { signHmacSha256 } from "../crypto";
import type { QrSpikeBufferRecord } from "./prisma-repositories";
import type { QrSpikeBufferCreateInput } from "./schemas";

export interface QrSpikeCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f73.qr_spike_buffer.ingested";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly eventKey: string;
    readonly batchSize: number;
    readonly queueLagMs: number;
    readonly ingestMode: "batched_pg_upsert" | "async_receipt_queued";
    readonly droppedCount: number;
    readonly asyncReceiptHmac: string;
  };
}

export interface QrSpikeEvaluationResult {
  readonly recordData: Omit<QrSpikeBufferRecord, "id" | "createdAt" | "updatedAt">;
  readonly retryScheduleMs: readonly number[];
  readonly ingestMode: "batched_pg_upsert" | "async_receipt_queued";
  readonly event: QrSpikeCloudEvent;
}

const QUEUE_LAG_THRESHOLD_MS = 500;
const ASYNC_RETRY_SCHEDULE_MS = [250, 750, 2000, 5000] as const;

export async function ingestQrSpikeBatch(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly signingKey: string;
  readonly input: QrSpikeBufferCreateInput;
  readonly degraded?: boolean;
}): Promise<QrSpikeEvaluationResult> {
  const uniqueScanIds = new Set(params.input.submissions.map((item) => item.scanId));
  const batchSize = uniqueScanIds.size;
  const lagExceeded = params.input.queueLagMs > QUEUE_LAG_THRESHOLD_MS;
  const ingestMode = lagExceeded ? "async_receipt_queued" : "batched_pg_upsert";
  const retryScheduleMs = lagExceeded ? [...ASYNC_RETRY_SCHEDULE_MS] : [];

  const receiptPayload = JSON.stringify({
    tenantId: params.tenantId,
    eventKey: params.input.eventKey,
    batchSize,
    queueLagMs: params.input.queueLagMs,
    ingestMode,
    scanIds: [...uniqueScanIds].toSorted(),
  });
  const asyncReceiptHmac = await signHmacSha256(params.signingKey, receiptPayload);

  return {
    recordData: {
      tenantId: params.tenantId,
      eventKey: params.input.eventKey,
      batchSize,
      queueLagMs: params.input.queueLagMs,
      ingestMode,
      droppedCount: 0,
      retryScheduleMsJson: retryScheduleMs,
      asyncReceiptHmac,
      degraded: Boolean(params.degraded) || lagExceeded,
      createdBy: params.actorId,
    },
    retryScheduleMs,
    ingestMode,
    event: {
      specversion: "1.0",
      id: `f73-${asyncReceiptHmac.slice(0, 16)}`,
      source: "/api/v2/fmgmake/high-volume-event-qr-spike-buffer",
      type: "fmgmake.r22.f73.qr_spike_buffer.ingested",
      time: new Date().toISOString(),
      subject: params.input.eventKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        eventKey: params.input.eventKey,
        batchSize,
        queueLagMs: params.input.queueLagMs,
        ingestMode,
        droppedCount: 0,
        asyncReceiptHmac,
      },
    },
  };
}
