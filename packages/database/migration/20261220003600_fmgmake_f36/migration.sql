-- R22-F36 (PR #77) Production PostgreSQL Migration

-- Batch 8 Production Migration: R22-F36 through R22-F40

CREATE TABLE IF NOT EXISTS "fmgmake_regional_shard_directory_f36" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "homeRegion" TEXT NOT NULL,
  "replicaRegionsJson" JSONB NOT NULL,
  "geoDnsPolicy" TEXT NOT NULL,
  "edgeLatencyP95Ms" INTEGER NOT NULL,
  "topologyDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_regional_shard_directory_f36_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_regional_shard_directory_f36_tenant_created_idx"
  ON "fmgmake_regional_shard_directory_f36" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_regional_shard_directory_f36_tenant_region_idx"
  ON "fmgmake_regional_shard_directory_f36" ("tenantId", "homeRegion");
