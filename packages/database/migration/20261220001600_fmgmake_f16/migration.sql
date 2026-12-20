-- R22-F16 (PR #57) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_api_key_grants_f16" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "grantName" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopesJson" TEXT NOT NULL,
    "sdkTarget" TEXT NOT NULL DEFAULT 'typescript',
    "contractVer" TEXT NOT NULL DEFAULT 'v1.0.0',
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_api_key_grants_f16_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_api_key_grants_f16_keyHash_key" ON "fmgmake_api_key_grants_f16"("keyHash");

CREATE INDEX IF NOT EXISTS "fmgmake_api_key_grants_f16_tenantId_revoked_createdAt_idx" ON "fmgmake_api_key_grants_f16"("tenantId", "revoked", "createdAt");
