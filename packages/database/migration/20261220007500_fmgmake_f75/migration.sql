-- R22-F75 (PR #116) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_dsar_erasures_f75" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "regulation" TEXT NOT NULL,
  "respondentHashSha256" TEXT NOT NULL,
  "purgedTablesJson" JSONB NOT NULL,
  "purgedRecordCount" INTEGER NOT NULL,
  "kAnonStatsPreserved" BOOLEAN NOT NULL DEFAULT true,
  "erasureCertHmac" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_dsar_erasures_f75_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_dsar_erasures_f75_tenantId_requestKey_key"
  ON "fmgmake_dsar_erasures_f75"("tenantId", "requestKey");

CREATE INDEX IF NOT EXISTS "fmgmake_dsar_erasures_f75_tenantId_respondentHashSha256_idx"
  ON "fmgmake_dsar_erasures_f75"("tenantId", "respondentHashSha256");

CREATE INDEX IF NOT EXISTS "fmgmake_dsar_erasures_f75_tenantId_createdAt_idx"
  ON "fmgmake_dsar_erasures_f75"("tenantId", "createdAt");
