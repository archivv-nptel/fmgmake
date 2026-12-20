-- R22-F47 (PR #88) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_ocr_prefill_jobs_f47" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "documentName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "payloadBytes" INTEGER NOT NULL,
  "ocrEngineAdapter" TEXT NOT NULL,
  "extractedFieldsJson" JSONB NOT NULL,
  "needsVerifyFields" JSONB NOT NULL,
  "ephemeralScanHash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_ocr_prefill_jobs_f47_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_ocr_prefill_jobs_f47_tenant_created_idx"
  ON "fmgmake_ocr_prefill_jobs_f47" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_ocr_prefill_jobs_f47_tenant_adapter_idx"
  ON "fmgmake_ocr_prefill_jobs_f47" ("tenantId", "ocrEngineAdapter");
