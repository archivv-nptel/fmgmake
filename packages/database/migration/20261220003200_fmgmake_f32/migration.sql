-- R22-F32 (PR #73) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_installed_extensions_f32" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "pluginId" TEXT NOT NULL,
  "pluginVersion" TEXT NOT NULL,
  "hookPoint" TEXT NOT NULL,
  "grantedCapabilities" JSONB NOT NULL,
  "manifestSignatureHex" TEXT NOT NULL,
  "sandboxColdStartMs" INTEGER NOT NULL,
  "executionReceiptHash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_installed_extensions_f32_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_installed_extensions_f32_tenant_created_idx"
  ON "fmgmake_installed_extensions_f32" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_installed_extensions_f32_tenant_plugin_idx"
  ON "fmgmake_installed_extensions_f32" ("tenantId", "pluginId");
