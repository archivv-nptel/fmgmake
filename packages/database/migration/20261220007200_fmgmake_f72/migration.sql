-- R22-F72 (PR #113) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_trust_boards_f72" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "boardSlug" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "publishedItemsJson" JSONB NOT NULL,
  "piiRedactionCount" INTEGER NOT NULL DEFAULT 0,
  "manualApprovalPassed" BOOLEAN NOT NULL DEFAULT true,
  "zeroPiiVerified" BOOLEAN NOT NULL DEFAULT true,
  "boardDigestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_trust_boards_f72_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_trust_boards_f72_tenantId_boardSlug_key"
  ON "fmgmake_trust_boards_f72"("tenantId", "boardSlug");

CREATE INDEX IF NOT EXISTS "fmgmake_trust_boards_f72_tenantId_createdAt_idx"
  ON "fmgmake_trust_boards_f72"("tenantId", "createdAt");
