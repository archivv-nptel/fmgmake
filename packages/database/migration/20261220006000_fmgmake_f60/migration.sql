-- R22-F60 (PR #101) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_payment_deposit_handoffs_f60" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "submissionKey" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "amountCents" INTEGER NOT NULL,
  "depositPercent" INTEGER NOT NULL DEFAULT 100,
  "chargeCents" INTEGER NOT NULL,
  "paymentStatus" TEXT NOT NULL,
  "r20SessionId" TEXT NOT NULL,
  "handoffSignatureHmac" TEXT NOT NULL,
  "partialSaveUrl" TEXT,
  "pciScopeZero" BOOLEAN NOT NULL DEFAULT true,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_payment_deposit_handoffs_f60_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_payment_deposit_handoffs_f60_tenantId_submissionKey_key"
  ON "fmgmake_payment_deposit_handoffs_f60"("tenantId", "submissionKey");

CREATE INDEX IF NOT EXISTS "fmgmake_payment_deposit_handoffs_f60_tenantId_createdAt_idx"
  ON "fmgmake_payment_deposit_handoffs_f60"("tenantId", "createdAt");
