-- R22-F78 (PR #119) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_unified_xm_syncs_f78" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "syncKey" TEXT NOT NULL,
  "pillar" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "targetsJson" JSONB NOT NULL,
  "syncMode" TEXT NOT NULL,
  "hipaaEnforced" BOOLEAN NOT NULL,
  "rebacVerified" BOOLEAN NOT NULL,
  "spineSignatureHmac" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fmgmake_unified_xm_syncs_f78_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_unified_xm_syncs_f78_tenantId_syncKey_key"
  ON "fmgmake_unified_xm_syncs_f78"("tenantId", "syncKey");

CREATE INDEX IF NOT EXISTS "fmgmake_unified_xm_syncs_f78_tenantId_createdAt_idx"
  ON "fmgmake_unified_xm_syncs_f78"("tenantId", "createdAt");
