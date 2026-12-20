-- R22-F80 (PR #121) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_autonomous_nl_runs_f80" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "runKey" TEXT NOT NULL,
  "nlBrief" TEXT NOT NULL,
  "toolsJson" JSONB NOT NULL,
  "status" TEXT NOT NULL,
  "hitlApproved" BOOLEAN NOT NULL DEFAULT false,
  "guardrailsJson" JSONB NOT NULL,
  "executionHmac" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fmgmake_autonomous_nl_runs_f80_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_autonomous_nl_runs_f80_tenantId_runKey_key"
  ON "fmgmake_autonomous_nl_runs_f80"("tenantId", "runKey");

CREATE INDEX IF NOT EXISTS "fmgmake_autonomous_nl_runs_f80_tenantId_createdAt_idx"
  ON "fmgmake_autonomous_nl_runs_f80"("tenantId", "createdAt");
