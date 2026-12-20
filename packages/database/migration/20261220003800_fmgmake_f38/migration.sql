-- R22-F38 (PR #79) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_standalone_web_workspace_f38" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "workspaceSlug" TEXT NOT NULL,
  "enabledRoutesJson" JSONB NOT NULL,
  "onboardingCompletedPct" INTEGER NOT NULL,
  "commandPaletteCount" INTEGER NOT NULL,
  "standaloneModeOnly" BOOLEAN NOT NULL DEFAULT TRUE,
  "configDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_standalone_web_workspace_f38_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_standalone_web_workspace_f38_tenant_created_idx"
  ON "fmgmake_standalone_web_workspace_f38" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_standalone_web_workspace_f38_tenant_slug_idx"
  ON "fmgmake_standalone_web_workspace_f38" ("tenantId", "workspaceSlug");
