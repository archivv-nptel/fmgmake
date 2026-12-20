-- R22-F15 (PR #56) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_ci_quality_snapshots_f15" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "pipelineRef" TEXT NOT NULL,
    "contractDriftCount" INTEGER NOT NULL DEFAULT 0,
    "breakingDriftCount" INTEGER NOT NULL DEFAULT 0,
    "idorProbesPassed" INTEGER NOT NULL DEFAULT 0,
    "idorProbesTotal" INTEGER NOT NULL DEFAULT 0,
    "loadP95Ms" INTEGER NOT NULL DEFAULT 0,
    "slaTargetMs" INTEGER NOT NULL DEFAULT 480000,
    "passed" BOOLEAN NOT NULL DEFAULT false,
    "reportJson" TEXT NOT NULL,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_ci_quality_snapshots_f15_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "fmgmake_ci_quality_snapshots_f15_tenantId_pipelineRef_createdAt_idx" ON "fmgmake_ci_quality_snapshots_f15"("tenantId", "pipelineRef", "createdAt");
