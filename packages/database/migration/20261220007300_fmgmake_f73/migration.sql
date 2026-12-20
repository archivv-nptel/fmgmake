-- R22-F73 (PR #114) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_qr_spike_buffers_f73" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "eventKey" TEXT NOT NULL,
  "batchSize" INTEGER NOT NULL,
  "queueLagMs" INTEGER NOT NULL,
  "ingestMode" TEXT NOT NULL,
  "droppedCount" INTEGER NOT NULL DEFAULT 0,
  "retryScheduleMsJson" JSONB NOT NULL,
  "asyncReceiptHmac" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_qr_spike_buffers_f73_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_qr_spike_buffers_f73_tenantId_eventKey_key"
  ON "fmgmake_qr_spike_buffers_f73"("tenantId", "eventKey");

CREATE INDEX IF NOT EXISTS "fmgmake_qr_spike_buffers_f73_tenantId_createdAt_idx"
  ON "fmgmake_qr_spike_buffers_f73"("tenantId", "createdAt");
