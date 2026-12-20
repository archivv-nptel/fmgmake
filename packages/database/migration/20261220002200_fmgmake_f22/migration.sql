-- R22-F22 (PR #63) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_collab_crdt_snapshots_f22" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "stateVectorHash" TEXT NOT NULL,
    "deltaPayloadJson" TEXT NOT NULL,
    "activeEditors" INTEGER NOT NULL DEFAULT 1,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_collab_crdt_snapshots_f22_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_collab_crdt_snapshots_f22_tenantId_documentId_key" ON "fmgmake_collab_crdt_snapshots_f22"("tenantId", "documentId");

CREATE INDEX IF NOT EXISTS "fmgmake_collab_crdt_snapshots_f22_tenantId_updatedAt_idx" ON "fmgmake_collab_crdt_snapshots_f22"("tenantId", "updatedAt");
