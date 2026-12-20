-- R22-F18 (PR #59) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_security_audit_ledger_f18" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "vaultItemKey" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "cipherHex" TEXT NOT NULL,
    "ivHex" TEXT NOT NULL,
    "previousChain" TEXT NOT NULL,
    "entryHmac" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL DEFAULT true,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_security_audit_ledger_f18_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "fmgmake_security_audit_ledger_f18_tenantId_vaultItemKey_createdAt_idx" ON "fmgmake_security_audit_ledger_f18"("tenantId", "vaultItemKey", "createdAt");
