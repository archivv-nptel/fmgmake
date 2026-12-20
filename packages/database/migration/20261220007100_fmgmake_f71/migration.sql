-- R22-F71 (PR #112) Production PostgreSQL Migration

-- Batch 15 (R22-F71 – R22-F75 | PRs #112 – #116) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_translation_qas_f71" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "surveyLocaleKey" TEXT NOT NULL,
  "sourceLocale" TEXT NOT NULL,
  "targetLocale" TEXT NOT NULL,
  "semanticParityScore" DOUBLE PRECISION NOT NULL,
  "parityPassed" BOOLEAN NOT NULL,
  "likertScaleDriftDetected" BOOLEAN NOT NULL DEFAULT false,
  "glossaryTermsJson" JSONB NOT NULL,
  "localePinnedSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_translation_qas_f71_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_translation_qas_f71_tenantId_surveyLocaleKey_key"
  ON "fmgmake_translation_qas_f71"("tenantId", "surveyLocaleKey");

CREATE INDEX IF NOT EXISTS "fmgmake_translation_qas_f71_tenantId_createdAt_idx"
  ON "fmgmake_translation_qas_f71"("tenantId", "createdAt");
