-- R22-F70 (PR #111) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_response_quotas_f70" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "quotaKey" TEXT NOT NULL,
  "maxQuota" INTEGER NOT NULL,
  "currentCount" INTEGER NOT NULL DEFAULT 0,
  "waitlistCount" INTEGER NOT NULL DEFAULT 0,
  "quotaReached" BOOLEAN NOT NULL DEFAULT false,
  "redirectUrl" TEXT NOT NULL,
  "lastActionStatus" TEXT NOT NULL,
  "digestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_response_quotas_f70_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_response_quotas_f70_tenantId_quotaKey_key"
  ON "fmgmake_response_quotas_f70"("tenantId", "quotaKey");

CREATE INDEX IF NOT EXISTS "fmgmake_response_quotas_f70_tenantId_createdAt_idx"
  ON "fmgmake_response_quotas_f70"("tenantId", "createdAt");
