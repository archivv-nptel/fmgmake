-- R22-F17 (PR #58) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_storage_partition_catalog_f17" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tableName" TEXT NOT NULL,
    "partitionKey" TEXT NOT NULL,
    "hashBucket" INTEGER NOT NULL,
    "rangeWindow" TEXT NOT NULL,
    "objectStoreUri" TEXT NOT NULL,
    "backupChecksum" TEXT NOT NULL,
    "estimatedRows" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_storage_partition_catalog_f17_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_storage_partition_catalog_f17_tenantId_tableName_partitionKey_key" ON "fmgmake_storage_partition_catalog_f17"("tenantId", "tableName", "partitionKey");

CREATE INDEX IF NOT EXISTS "fmgmake_storage_partition_catalog_f17_tenantId_status_rangeWindow_idx" ON "fmgmake_storage_partition_catalog_f17"("tenantId", "status", "rangeWindow");
