-- R22-F25 (PR #66) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_experiment_assignments_f25" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "bucket" INTEGER NOT NULL,
    "rolloutPct" INTEGER NOT NULL DEFAULT 0,
    "variant" TEXT NOT NULL,
    "overrideRule" BOOLEAN NOT NULL DEFAULT false,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_experiment_assignments_f25_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_experiment_assignments_f25_tenantId_flagKey_subjectId_key" ON "fmgmake_experiment_assignments_f25"("tenantId", "flagKey", "subjectId");

CREATE INDEX IF NOT EXISTS "fmgmake_experiment_assignments_f25_tenantId_flagKey_variant_idx" ON "fmgmake_experiment_assignments_f25"("tenantId", "flagKey", "variant");
