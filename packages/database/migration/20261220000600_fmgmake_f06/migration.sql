-- R22-F06 (PR #47) Production PostgreSQL Migration

-- FmgMake Batch 2 (R22-F06..R22-F10) production persistence migration

CREATE TABLE IF NOT EXISTS "FmgMakeAmpPollVote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "pollId" TEXT NOT NULL,
    "optionId" TEXT NOT NULL,
    "voterHash" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "auditChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FmgMakeAmpPollVote_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeAmpPollVote_tenantId_idempotencyKey_key"
    ON "FmgMakeAmpPollVote"("tenantId", "idempotencyKey");

CREATE INDEX IF NOT EXISTS "FmgMakeAmpPollVote_tenantId_pollId_idx"
    ON "FmgMakeAmpPollVote"("tenantId", "pollId");
