-- R22-F69 (PR #110) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_agency_sub_orgs_f69" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "subOrgSlug" TEXT NOT NULL,
  "clientBrandName" TEXT NOT NULL,
  "delegatedAdminEmail" TEXT NOT NULL,
  "whiteLabelDomain" TEXT NOT NULL,
  "rlsPolicyKey" TEXT NOT NULL,
  "switchTokenHmac" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_agency_sub_orgs_f69_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_agency_sub_orgs_f69_tenantId_subOrgSlug_key"
  ON "fmgmake_agency_sub_orgs_f69"("tenantId", "subOrgSlug");

CREATE INDEX IF NOT EXISTS "fmgmake_agency_sub_orgs_f69_tenantId_createdAt_idx"
  ON "fmgmake_agency_sub_orgs_f69"("tenantId", "createdAt");
