-- R22-F41 (PR #82) Production PostgreSQL Migration

-- Batch 9 Production Migration: R22-F41 through R22-F45

CREATE TABLE IF NOT EXISTS "fmgmake_nps_driver_runs_f41" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "surveyId" TEXT NOT NULL,
  "sampleSize" INTEGER NOT NULL,
  "rSquared" DOUBLE PRECISION NOT NULL,
  "smallSampleWarning" BOOLEAN NOT NULL DEFAULT FALSE,
  "driverWeightsJson" JSONB NOT NULL,
  "narrativeSummary" TEXT NOT NULL,
  "digestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_nps_driver_runs_f41_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_nps_driver_runs_f41_tenant_run_uniq"
  ON "fmgmake_nps_driver_runs_f41" ("tenantId", "runId");

CREATE INDEX IF NOT EXISTS "fmgmake_nps_driver_runs_f41_tenant_created_idx"
  ON "fmgmake_nps_driver_runs_f41" ("tenantId", "createdAt");
