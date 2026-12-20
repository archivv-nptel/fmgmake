-- R22-F40 (PR #81) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_platform_integration_claims_f40" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "targetPlatform" TEXT NOT NULL,
  "sdkContractVersion" TEXT NOT NULL,
  "verifiedOidcSub" TEXT NOT NULL,
  "verifiedOidcIssuer" TEXT NOT NULL,
  "integratedReposJson" JSONB NOT NULL,
  "standalonePreserved" BOOLEAN NOT NULL DEFAULT TRUE,
  "claimDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_platform_integration_claims_f40_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_platform_integration_claims_f40_tenant_created_idx"
  ON "fmgmake_platform_integration_claims_f40" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_platform_integration_claims_f40_tenant_platform_idx"
  ON "fmgmake_platform_integration_claims_f40" ("tenantId", "targetPlatform");
