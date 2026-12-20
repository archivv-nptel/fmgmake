-- R22-F77 (PR #118) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_mobile_sdk_releases_f77" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "releaseKey" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "sdkVersion" TEXT NOT NULL,
  "bundleSizeKb" DOUBLE PRECISION NOT NULL,
  "crashFreeRate" DOUBLE PRECISION NOT NULL,
  "offlineQueueEnabled" BOOLEAN NOT NULL DEFAULT true,
  "budgetPassed" BOOLEAN NOT NULL,
  "releaseSignatureHmac" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fmgmake_mobile_sdk_releases_f77_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_mobile_sdk_releases_f77_tenantId_releaseKey_key"
  ON "fmgmake_mobile_sdk_releases_f77"("tenantId", "releaseKey");

CREATE INDEX IF NOT EXISTS "fmgmake_mobile_sdk_releases_f77_tenantId_createdAt_idx"
  ON "fmgmake_mobile_sdk_releases_f77"("tenantId", "createdAt");
