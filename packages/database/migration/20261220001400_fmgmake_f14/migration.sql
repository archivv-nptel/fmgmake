-- R22-F14 (PR #55) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_search_sync_checkpoints_f14" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "indexName" TEXT NOT NULL,
    "cursorToken" TEXT NOT NULL,
    "docsIndexed" INTEGER NOT NULL DEFAULT 0,
    "vectorDim" INTEGER NOT NULL DEFAULT 8,
    "rrfK" INTEGER NOT NULL DEFAULT 60,
    "status" TEXT NOT NULL DEFAULT 'synced',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_search_sync_checkpoints_f14_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_search_documents_f14" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "indexName" TEXT NOT NULL,
    "externalDocId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "embeddingJson" TEXT NOT NULL,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_search_documents_f14_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_search_sync_checkpoints_f14_tenantId_indexName_key" ON "fmgmake_search_sync_checkpoints_f14"("tenantId", "indexName");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_search_documents_f14_tenantId_indexName_externalDocId_key" ON "fmgmake_search_documents_f14"("tenantId", "indexName", "externalDocId");

CREATE INDEX IF NOT EXISTS "fmgmake_search_documents_f14_tenantId_indexName_idx" ON "fmgmake_search_documents_f14"("tenantId", "indexName");
