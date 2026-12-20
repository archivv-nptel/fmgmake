-- R22-F20 (PR #61) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_billing_entitlements_f20" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "planTier" TEXT NOT NULL DEFAULT 'free',
    "billingWindow" TEXT NOT NULL,
    "monthlyQuota" INTEGER NOT NULL DEFAULT 1000,
    "usedUnits" INTEGER NOT NULL DEFAULT 0,
    "overageUnits" INTEGER NOT NULL DEFAULT 0,
    "stripeCustomerId" TEXT,
    "entitlementHmac" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_billing_entitlements_f20_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_billing_entitlements_f20_tenantId_billingWindow_key" ON "fmgmake_billing_entitlements_f20"("tenantId", "billingWindow");

CREATE INDEX IF NOT EXISTS "fmgmake_billing_entitlements_f20_tenantId_planTier_status_idx" ON "fmgmake_billing_entitlements_f20"("tenantId", "planTier", "status");
