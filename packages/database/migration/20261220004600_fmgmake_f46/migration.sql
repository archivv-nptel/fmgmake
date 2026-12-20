-- R22-F46 (PR #87) Production PostgreSQL Migration

-- Batch 10 Production Migration: R22-F46 through R22-F50

CREATE TABLE IF NOT EXISTS "fmgmake_esign_envelopes_f46" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "formId" TEXT NOT NULL,
  "submissionId" TEXT NOT NULL,
  "signersJson" JSONB NOT NULL,
  "documentSha256Hex" TEXT NOT NULL,
  "sealSignatureHex" TEXT NOT NULL,
  "complianceProfile" TEXT NOT NULL,
  "outboxStatus" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_esign_envelopes_f46_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_esign_envelopes_f46_tenant_created_idx"
  ON "fmgmake_esign_envelopes_f46" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_esign_envelopes_f46_tenant_sub_idx"
  ON "fmgmake_esign_envelopes_f46" ("tenantId", "submissionId");
