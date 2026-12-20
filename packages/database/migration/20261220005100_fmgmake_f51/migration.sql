-- R22-F51 (PR #92) Production PostgreSQL Migration

-- Batch 11 (R22-F51 – R22-F55 | PRs #92 – #96) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_van_westendorp_labs_f51" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "studyKey" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "sampleSize" INTEGER NOT NULL,
  "opp" DOUBLE PRECISION NOT NULL,
  "idp" DOUBLE PRECISION NOT NULL,
  "pmc" DOUBLE PRECISION NOT NULL,
  "pme" DOUBLE PRECISION NOT NULL,
  "optimalBandMin" DOUBLE PRECISION NOT NULL,
  "optimalBandMax" DOUBLE PRECISION NOT NULL,
  "r38Summary" TEXT NOT NULL,
  "responsesJson" JSONB NOT NULL,
  "digestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_van_westendorp_labs_f51_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_van_westendorp_labs_f51_tenantId_studyKey_key"
  ON "fmgmake_van_westendorp_labs_f51"("tenantId", "studyKey");

CREATE INDEX IF NOT EXISTS "fmgmake_van_westendorp_labs_f51_tenantId_createdAt_idx"
  ON "fmgmake_van_westendorp_labs_f51"("tenantId", "createdAt");
