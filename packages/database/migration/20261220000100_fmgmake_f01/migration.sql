BEGIN;
SET LOCAL lock_timeout = '5s';
-- R22-F01 (PR #9) Production PostgreSQL Migration

-- FmgMake Batch 1 (R22-F01..R22-F05) production persistence migration

CREATE TABLE IF NOT EXISTS "FmgMakeRebacTuple" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL REFERENCES "Organization"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "objectType" TEXT NOT NULL,
    "objectId" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "zedToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeRebacTuple_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_rebac_tuple_identity"
    ON "FmgMakeRebacTuple"("tenantId", "objectType", "objectId", "relation", "subjectType", "subjectId");

CREATE INDEX IF NOT EXISTS "FmgMakeRebacTuple_tenantId_objectType_objectId_idx"
    ON "FmgMakeRebacTuple"("tenantId", "objectType", "objectId");

CREATE INDEX IF NOT EXISTS "FmgMakeRebacTuple_tenantId_subjectType_subjectId_idx"
    ON "FmgMakeRebacTuple"("tenantId", "subjectType", "subjectId");

CREATE TABLE IF NOT EXISTS "RebacReplay" (
    "tenantId" TEXT NOT NULL REFERENCES "Organization"("id") ON UPDATE CASCADE ON DELETE CASCADE,
    "key" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("tenantId", "key")
);
CREATE INDEX IF NOT EXISTS "RebacReplay_createdAt_idx" ON "RebacReplay" ("createdAt");
COMMIT;
