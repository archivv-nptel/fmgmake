-- R22-F30 (PR #71) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_ocr_extraction_jobs_f30" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "attachmentName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "payloadBytes" INTEGER NOT NULL,
  "pageCount" INTEGER NOT NULL,
  "ocrEngineTier" TEXT NOT NULL,
  "confidenceScore" DOUBLE PRECISION NOT NULL,
  "boxesJson" JSONB NOT NULL,
  "markdownTable" TEXT NOT NULL,
  "perPageLatencyMs" INTEGER NOT NULL,
  "contentHashHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_ocr_extraction_jobs_f30_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_ocr_extraction_jobs_f30_tenant_created_idx"
  ON "fmgmake_ocr_extraction_jobs_f30" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_ocr_extraction_jobs_f30_tenant_tier_idx"
  ON "fmgmake_ocr_extraction_jobs_f30" ("tenantId", "ocrEngineTier");
