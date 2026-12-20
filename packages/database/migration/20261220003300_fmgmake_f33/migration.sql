-- R22-F33 (PR #74) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_i18n_override_bundles_f33" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "localeCode" TEXT NOT NULL,
  "textDirection" TEXT NOT NULL,
  "complianceRegime" TEXT NOT NULL,
  "icuMessagesJson" JSONB NOT NULL,
  "extractedKeyCount" INTEGER NOT NULL,
  "estimatedGzipBytes" INTEGER NOT NULL,
  "bundleHashHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_i18n_override_bundles_f33_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_i18n_override_bundles_f33_tenant_created_idx"
  ON "fmgmake_i18n_override_bundles_f33" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_i18n_override_bundles_f33_tenant_locale_idx"
  ON "fmgmake_i18n_override_bundles_f33" ("tenantId", "localeCode");
