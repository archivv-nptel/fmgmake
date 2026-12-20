-- R22-F56 (PR #97) Production PostgreSQL Migration

-- Batch 12 (R22-F56 – R22-F60 | PRs #97 – #101) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_custom_domain_hubs_f56" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "hostname" TEXT NOT NULL,
  "brandName" TEXT NOT NULL,
  "hidePlatformBranding" BOOLEAN NOT NULL DEFAULT true,
  "cookieName" TEXT NOT NULL,
  "dnsVerified" BOOLEAN NOT NULL DEFAULT false,
  "txtVerificationToken" TEXT NOT NULL,
  "verificationGuide" TEXT NOT NULL,
  "tlsStatus" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_custom_domain_hubs_f56_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_custom_domain_hubs_f56_tenantId_hostname_key"
  ON "fmgmake_custom_domain_hubs_f56"("tenantId", "hostname");

CREATE INDEX IF NOT EXISTS "fmgmake_custom_domain_hubs_f56_tenantId_createdAt_idx"
  ON "fmgmake_custom_domain_hubs_f56"("tenantId", "createdAt");
