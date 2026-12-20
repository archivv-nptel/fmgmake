-- R22-F55 (PR #96) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_pii_scrub_records_f55" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "responseKey" TEXT NOT NULL,
  "scrubbedText" TEXT NOT NULL,
  "redactionCount" INTEGER NOT NULL,
  "redactedTypesJson" JSONB NOT NULL,
  "encryptedVaultCipher" TEXT NOT NULL,
  "encryptedVaultIv" TEXT NOT NULL,
  "scrubDigestSha256" TEXT NOT NULL,
  "reversibleEnabled" BOOLEAN NOT NULL DEFAULT true,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_pii_scrub_records_f55_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_pii_scrub_records_f55_tenantId_responseKey_key"
  ON "fmgmake_pii_scrub_records_f55"("tenantId", "responseKey");

CREATE INDEX IF NOT EXISTS "fmgmake_pii_scrub_records_f55_tenantId_createdAt_idx"
  ON "fmgmake_pii_scrub_records_f55"("tenantId", "createdAt");
