-- R22-F76 (PR #117) Production PostgreSQL Migration

-- FmgMake Batch 16 (R22-F76..R22-F80) PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_fatigue_windows_f76" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "respondentKey" TEXT NOT NULL,
  "optedOut" BOOLEAN NOT NULL DEFAULT false,
  "coldStartApplied" BOOLEAN NOT NULL DEFAULT false,
  "cooldownHours" INTEGER NOT NULL,
  "optimalSendHourUtc" INTEGER NOT NULL,
  "fatigueScore" DOUBLE PRECISION NOT NULL,
  "eligibleToSend" BOOLEAN NOT NULL,
  "decisionReason" TEXT NOT NULL,
  "auditDigestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fmgmake_fatigue_windows_f76_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_fatigue_windows_f76_tenantId_respondentKey_key"
  ON "fmgmake_fatigue_windows_f76"("tenantId", "respondentKey");

CREATE INDEX IF NOT EXISTS "fmgmake_fatigue_windows_f76_tenantId_createdAt_idx"
  ON "fmgmake_fatigue_windows_f76"("tenantId", "createdAt");
