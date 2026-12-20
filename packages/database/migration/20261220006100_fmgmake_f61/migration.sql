-- R22-F61 (PR #102) Production PostgreSQL Migration

-- Batch 13 (R22-F61 – R22-F65 | PRs #102 – #106) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_review_nudges_f61" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "campaignKey" TEXT NOT NULL,
  "targetPlatform" TEXT NOT NULL,
  "deepLinkUrl" TEXT NOT NULL,
  "promptCopy" TEXT NOT NULL,
  "ftcNonGatedCompliant" BOOLEAN NOT NULL DEFAULT true,
  "neutralWordingPassed" BOOLEAN NOT NULL DEFAULT true,
  "trackingSigHmac" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_review_nudges_f61_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_review_nudges_f61_tenantId_campaignKey_key"
  ON "fmgmake_review_nudges_f61"("tenantId", "campaignKey");

CREATE INDEX IF NOT EXISTS "fmgmake_review_nudges_f61_tenantId_createdAt_idx"
  ON "fmgmake_review_nudges_f61"("tenantId", "createdAt");
