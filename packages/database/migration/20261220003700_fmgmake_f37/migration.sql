-- R22-F37 (PR #78) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_ecosystem_federation_links_f37" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "partnerOrgId" TEXT NOT NULL,
  "datasetSlug" TEXT NOT NULL,
  "negotiatedCapsJson" JSONB NOT NULL,
  "handshakeLatencyMs" INTEGER NOT NULL,
  "contractSignatureHex" TEXT NOT NULL,
  "eventSummary" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_ecosystem_federation_links_f37_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_ecosystem_federation_links_f37_tenant_created_idx"
  ON "fmgmake_ecosystem_federation_links_f37" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_ecosystem_federation_links_f37_tenant_partner_idx"
  ON "fmgmake_ecosystem_federation_links_f37" ("tenantId", "partnerOrgId");
