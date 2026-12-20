-- R22-F74 (PR #115) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_air_gap_bundles_f74" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "bundleKey" TEXT NOT NULL,
  "helmChartVersion" TEXT NOT NULL,
  "localR38Endpoint" TEXT NOT NULL,
  "zeroExternalEgress" BOOLEAN NOT NULL DEFAULT true,
  "offlineLicenseValid" BOOLEAN NOT NULL,
  "licenseSignatureHmac" TEXT NOT NULL,
  "manifestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_air_gap_bundles_f74_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_air_gap_bundles_f74_tenantId_bundleKey_key"
  ON "fmgmake_air_gap_bundles_f74"("tenantId", "bundleKey");

CREATE INDEX IF NOT EXISTS "fmgmake_air_gap_bundles_f74_tenantId_createdAt_idx"
  ON "fmgmake_air_gap_bundles_f74"("tenantId", "createdAt");
