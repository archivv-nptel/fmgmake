-- R22-F42 (PR #83) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_partial_submissions_f42" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "formId" TEXT NOT NULL,
  "resumeTokenHashHex" TEXT NOT NULL,
  "encryptedDraftB64" TEXT NOT NULL,
  "encryptionAlg" TEXT NOT NULL DEFAULT 'aes-256-gcm',
  "currentPage" INTEGER NOT NULL,
  "totalPages" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_partial_submissions_f42_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_partial_submissions_f42_tenant_created_idx"
  ON "fmgmake_partial_submissions_f42" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_partial_submissions_f42_tenant_token_idx"
  ON "fmgmake_partial_submissions_f42" ("tenantId", "resumeTokenHashHex");
