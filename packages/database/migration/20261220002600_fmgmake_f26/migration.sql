-- R22-F26 (PR #67) Production PostgreSQL Migration

-- Batch 6 Production Migration: R22-F26 through R22-F30

CREATE TABLE IF NOT EXISTS "fmgmake_comms_delivery_log_f26" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "senderDomain" TEXT NOT NULL,
  "recipientEmail" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "dkimSignatureHex" TEXT NOT NULL,
  "mtaStsPolicyMode" TEXT NOT NULL,
  "replyCorrelationId" TEXT NOT NULL,
  "encryptedPayloadB64" TEXT NOT NULL,
  "enqueueLatencyMs" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_comms_delivery_log_f26_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_comms_delivery_log_f26_tenant_created_idx"
  ON "fmgmake_comms_delivery_log_f26" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_comms_delivery_log_f26_tenant_corr_idx"
  ON "fmgmake_comms_delivery_log_f26" ("tenantId", "replyCorrelationId");
