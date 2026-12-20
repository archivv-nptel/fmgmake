-- R22-F07 (PR #48) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeConsentRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "subjectToken" TEXT NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'granted',
    "encryptedBlob" TEXT NOT NULL,
    "ivHex" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "auditChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeConsentRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeConsentRecord_tenantId_idempotencyKey_key"
    ON "FmgMakeConsentRecord"("tenantId", "idempotencyKey");

CREATE INDEX IF NOT EXISTS "FmgMakeConsentRecord_tenantId_subjectToken_status_idx"
    ON "FmgMakeConsentRecord"("tenantId", "subjectToken", "status");
