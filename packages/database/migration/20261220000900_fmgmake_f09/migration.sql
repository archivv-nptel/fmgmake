-- R22-F09 (PR #50) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeReliabilityOutbox" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeReliabilityOutbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeReliabilityOutbox_tenantId_idempotencyKey_key"
    ON "FmgMakeReliabilityOutbox"("tenantId", "idempotencyKey");

CREATE INDEX IF NOT EXISTS "FmgMakeReliabilityOutbox_tenantId_status_idx"
    ON "FmgMakeReliabilityOutbox"("tenantId", "status");
