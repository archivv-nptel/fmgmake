-- R22-F48 (PR #89) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_b2b_health_rollups_f48" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "accountDomain" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "matchedByFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "respondentCount" INTEGER NOT NULL,
  "weightedNpsScore" DOUBLE PRECISION NOT NULL,
  "healthBand" TEXT NOT NULL,
  "r26SyncDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_b2b_health_rollups_f48_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_b2b_health_rollups_f48_tenant_created_idx"
  ON "fmgmake_b2b_health_rollups_f48" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_b2b_health_rollups_f48_tenant_domain_idx"
  ON "fmgmake_b2b_health_rollups_f48" ("tenantId", "accountDomain");
