-- R22-F68 (PR #109) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_legal_form_locks_f68" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "formKey" TEXT NOT NULL,
  "versionNumber" INTEGER NOT NULL,
  "workflowState" TEXT NOT NULL,
  "hotfixFastTrackUsed" BOOLEAN NOT NULL DEFAULT false,
  "r38ComplianceLint" TEXT NOT NULL,
  "immutableVersionSha256" TEXT NOT NULL,
  "legalSignoffHmac" TEXT NOT NULL,
  "schemaPayloadJson" JSONB NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_legal_form_locks_f68_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_legal_form_locks_f68_tenantId_formKey_key"
  ON "fmgmake_legal_form_locks_f68"("tenantId", "formKey");

CREATE INDEX IF NOT EXISTS "fmgmake_legal_form_locks_f68_tenantId_createdAt_idx"
  ON "fmgmake_legal_form_locks_f68"("tenantId", "createdAt");
