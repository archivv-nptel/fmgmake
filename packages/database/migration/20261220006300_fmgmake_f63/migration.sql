-- R22-F63 (PR #104) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_experiment_stratified_f63" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "experimentKey" TEXT NOT NULL,
  "samplingMode" TEXT NOT NULL,
  "targetQuotaPerArm" INTEGER NOT NULL,
  "armCountsJson" JSONB NOT NULL,
  "maxSkewPercent" DOUBLE PRECISION NOT NULL,
  "withinSkewBudget" BOOLEAN NOT NULL,
  "allocationHash" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_experiment_stratified_f63_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_experiment_stratified_f63_tenantId_experimentKey_key"
  ON "fmgmake_experiment_stratified_f63"("tenantId", "experimentKey");

CREATE INDEX IF NOT EXISTS "fmgmake_experiment_stratified_f63_tenantId_createdAt_idx"
  ON "fmgmake_experiment_stratified_f63"("tenantId", "createdAt");
