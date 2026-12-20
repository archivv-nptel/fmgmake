-- R22-F05 (PR #46) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeBranchingDag" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dagId" TEXT NOT NULL,
    "nodesJson" JSONB NOT NULL,
    "edgesJson" JSONB NOT NULL,
    "policyHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeBranchingDag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeBranchingDag_tenantId_dagId_key"
    ON "FmgMakeBranchingDag"("tenantId", "dagId");

CREATE INDEX IF NOT EXISTS "FmgMakeBranchingDag_tenantId_idx"
    ON "FmgMakeBranchingDag"("tenantId");
