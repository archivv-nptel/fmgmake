-- R22-F39 (PR #80) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_desktop_vault_sync_f39" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "kioskDeviceId" TEXT NOT NULL,
  "osPlatform" TEXT NOT NULL,
  "kioskAutoResetSec" INTEGER NOT NULL,
  "vaultCipherB64" TEXT NOT NULL,
  "deltaCursorSeq" INTEGER NOT NULL,
  "conflictCount" INTEGER NOT NULL,
  "vaultChecksumHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_desktop_vault_sync_f39_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_desktop_vault_sync_f39_tenant_created_idx"
  ON "fmgmake_desktop_vault_sync_f39" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_desktop_vault_sync_f39_tenant_device_idx"
  ON "fmgmake_desktop_vault_sync_f39" ("tenantId", "kioskDeviceId");
