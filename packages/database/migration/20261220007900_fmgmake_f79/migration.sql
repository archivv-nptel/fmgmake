-- R22-F79 (PR #120) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_open_weight_models_f79" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "profileKey" TEXT NOT NULL,
  "tier" TEXT NOT NULL,
  "modelId" TEXT NOT NULL,
  "weightLicense" TEXT NOT NULL,
  "licenseAudited" BOOLEAN NOT NULL,
  "estCostPer100kUsd" DOUBLE PRECISION NOT NULL,
  "manifestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fmgmake_open_weight_models_f79_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_open_weight_models_f79_tenantId_profileKey_key"
  ON "fmgmake_open_weight_models_f79"("tenantId", "profileKey");

CREATE INDEX IF NOT EXISTS "fmgmake_open_weight_models_f79_tenantId_createdAt_idx"
  ON "fmgmake_open_weight_models_f79"("tenantId", "createdAt");
