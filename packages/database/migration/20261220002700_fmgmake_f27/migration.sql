-- R22-F27 (PR #68) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_enterprise_scim_sync_f27" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "protocol" TEXT NOT NULL,
  "scimGroupId" TEXT NOT NULL,
  "rebacObjectRef" TEXT NOT NULL,
  "rebacRelation" TEXT NOT NULL,
  "subjectExternalId" TEXT NOT NULL,
  "assertionDigestHex" TEXT NOT NULL,
  "auditPrevHashHex" TEXT NOT NULL,
  "auditEntryHashHex" TEXT NOT NULL,
  "propagationMs" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_enterprise_scim_sync_f27_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_enterprise_scim_sync_f27_tenant_created_idx"
  ON "fmgmake_enterprise_scim_sync_f27" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_enterprise_scim_sync_f27_tenant_group_idx"
  ON "fmgmake_enterprise_scim_sync_f27" ("tenantId", "scimGroupId");
