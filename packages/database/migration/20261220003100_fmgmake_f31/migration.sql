-- R22-F31 (PR #72) Production PostgreSQL Migration

-- Batch 7 Production Migration: R22-F31 through R22-F35

CREATE TABLE IF NOT EXISTS "fmgmake_deployment_release_meta_f31" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "releaseVersion" TEXT NOT NULL,
  "helmChartName" TEXT NOT NULL,
  "targetCluster" TEXT NOT NULL,
  "airGappedRegistry" TEXT NOT NULL,
  "imageDigestsJson" JSONB NOT NULL,
  "bundleSignatureHex" TEXT NOT NULL,
  "reconciliationState" TEXT NOT NULL,
  "bootEstimateSec" INTEGER NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_deployment_release_meta_f31_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_deployment_release_meta_f31_tenant_created_idx"
  ON "fmgmake_deployment_release_meta_f31" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_deployment_release_meta_f31_tenant_ver_idx"
  ON "fmgmake_deployment_release_meta_f31" ("tenantId", "releaseVersion");
