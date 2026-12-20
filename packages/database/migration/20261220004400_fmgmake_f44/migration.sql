-- R22-F44 (PR #85) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_fair_volume_ledger_f44" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "billingPeriod" TEXT NOT NULL,
  "submittedResponses" INTEGER NOT NULL,
  "botFilteredResponses" INTEGER NOT NULL,
  "billableResponses" INTEGER NOT NULL,
  "mtuTaxCharged" INTEGER NOT NULL DEFAULT 0,
  "ledgerDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_fair_volume_ledger_f44_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_fair_volume_ledger_f44_tenant_created_idx"
  ON "fmgmake_fair_volume_ledger_f44" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_fair_volume_ledger_f44_tenant_period_idx"
  ON "fmgmake_fair_volume_ledger_f44" ("tenantId", "billingPeriod");
