-- R22-F65 (PR #106) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_survey_gitops_specs_f65" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "surveySlug" TEXT NOT NULL,
  "schemaVersion" TEXT NOT NULL,
  "migrationVersion" TEXT,
  "breakingChangeDetected" BOOLEAN NOT NULL DEFAULT false,
  "diffSummaryJson" JSONB NOT NULL,
  "canonicalSchemaJson" JSONB NOT NULL,
  "gitAuditSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_survey_gitops_specs_f65_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_survey_gitops_specs_f65_tenantId_surveySlug_schemaVersion_key"
  ON "fmgmake_survey_gitops_specs_f65"("tenantId", "surveySlug", "schemaVersion");

CREATE INDEX IF NOT EXISTS "fmgmake_survey_gitops_specs_f65_tenantId_createdAt_idx"
  ON "fmgmake_survey_gitops_specs_f65"("tenantId", "createdAt");
