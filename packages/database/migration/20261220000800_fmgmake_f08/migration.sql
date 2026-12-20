-- R22-F08 (PR #49) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeWebhookEndpoint" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "targetUrl" TEXT NOT NULL,
    "eventTypesJson" JSONB NOT NULL,
    "secretCipher" TEXT NOT NULL,
    "secretIvHex" TEXT NOT NULL,
    "secretKeyId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeWebhookEndpoint_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FmgMakeWebhookEndpoint_tenantId_active_idx"
    ON "FmgMakeWebhookEndpoint"("tenantId", "active");

-- Wave 2 Remediation Batch 2 (R22-F06 through R22-F10) additive migration
-- Adds persistent webhook delivery log table for R22-F08.
CREATE TABLE IF NOT EXISTS "FmgMakeWebhookDelivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "endpointId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'signed',
    "signatureHeader" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FmgMakeWebhookDelivery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FmgMakeWebhookDelivery_tenantId_endpointId_createdAt_idx"
ON "FmgMakeWebhookDelivery"("tenantId", "endpointId", "createdAt");
