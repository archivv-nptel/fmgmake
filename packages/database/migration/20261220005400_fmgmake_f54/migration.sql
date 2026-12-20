-- R22-F54 (PR #95) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_churn_save_offers_f54" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "subscriptionId" TEXT NOT NULL,
  "cancelReason" TEXT NOT NULL,
  "offerCode" TEXT NOT NULL,
  "offerEligible" BOOLEAN NOT NULL,
  "abuseGuardTriggered" BOOLEAN NOT NULL DEFAULT false,
  "accepted" BOOLEAN NOT NULL DEFAULT false,
  "r20ActionStatus" TEXT NOT NULL,
  "auditSealHmac" TEXT NOT NULL,
  "r38ReasonSummary" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_churn_save_offers_f54_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_churn_save_offers_f54_tenantId_subscriptionId_createdAt_idx"
  ON "fmgmake_churn_save_offers_f54"("tenantId", "subscriptionId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_churn_save_offers_f54_tenantId_createdAt_idx"
  ON "fmgmake_churn_save_offers_f54"("tenantId", "createdAt");
