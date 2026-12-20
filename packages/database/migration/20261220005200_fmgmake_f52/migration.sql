-- R22-F52 (PR #93) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_pmf_cohorts_f52" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "cohortKey" TEXT NOT NULL,
  "productArea" TEXT NOT NULL,
  "sampleSize" INTEGER NOT NULL,
  "veryDisappointed" INTEGER NOT NULL,
  "somewhatDisappointed" INTEGER NOT NULL,
  "notDisappointed" INTEGER NOT NULL,
  "noLongerUse" INTEGER NOT NULL,
  "pmfPercent" DOUBLE PRECISION NOT NULL,
  "meetsBenchmark" BOOLEAN NOT NULL,
  "samplingSeedHash" TEXT NOT NULL,
  "r38SegmentInsight" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_pmf_cohorts_f52_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_pmf_cohorts_f52_tenantId_cohortKey_key"
  ON "fmgmake_pmf_cohorts_f52"("tenantId", "cohortKey");

CREATE INDEX IF NOT EXISTS "fmgmake_pmf_cohorts_f52_tenantId_createdAt_idx"
  ON "fmgmake_pmf_cohorts_f52"("tenantId", "createdAt");
