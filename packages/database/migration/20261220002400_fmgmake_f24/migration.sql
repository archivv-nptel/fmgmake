-- R22-F24 (PR #65) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_document_export_jobs_f24" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'pdf/a',
    "payloadJson" TEXT NOT NULL,
    "renderedDigest" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'completed',
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_document_export_jobs_f24_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "fmgmake_document_export_jobs_f24_tenantId_templateId_status_idx" ON "fmgmake_document_export_jobs_f24"("tenantId", "templateId", "status");
