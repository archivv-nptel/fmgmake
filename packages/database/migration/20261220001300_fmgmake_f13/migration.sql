-- R22-F13 (PR #54) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_cloudevents_outbox_f13" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "signatureHmac" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_cloudevents_outbox_f13_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_cloudevents_outbox_f13_tenantId_idempotencyKey_key" ON "fmgmake_cloudevents_outbox_f13"("tenantId", "idempotencyKey");

CREATE INDEX IF NOT EXISTS "fmgmake_cloudevents_outbox_f13_tenantId_status_nextAttemptAt_idx" ON "fmgmake_cloudevents_outbox_f13"("tenantId", "status", "nextAttemptAt");
