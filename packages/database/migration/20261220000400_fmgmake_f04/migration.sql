-- R22-F04 (PR #45) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeSentimentResponse" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "themeKey" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FmgMakeSentimentResponse_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FmgMakeSentimentResponse_tenantId_themeKey_idx"
    ON "FmgMakeSentimentResponse"("tenantId", "themeKey");

CREATE TABLE IF NOT EXISTS "FmgMakeSentimentCluster" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "themeKey" TEXT NOT NULL,
    "polarity" TEXT NOT NULL,
    "responseCount" INTEGER NOT NULL DEFAULT 0,
    "avgScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeSentimentCluster_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeSentimentCluster_tenantId_themeKey_key"
    ON "FmgMakeSentimentCluster"("tenantId", "themeKey");

CREATE INDEX IF NOT EXISTS "FmgMakeSentimentCluster_tenantId_polarity_idx"
    ON "FmgMakeSentimentCluster"("tenantId", "polarity");

-- Wave 2 Remediation Batch 1 (R22-F01 through R22-F05) additive migration
-- Adds responseText column for deterministic server-side sentiment scoring in R22-F04.
ALTER TABLE "FmgMakeSentimentResponse"
ADD COLUMN IF NOT EXISTS "responseText" TEXT;
