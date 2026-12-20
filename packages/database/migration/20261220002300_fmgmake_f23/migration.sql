-- R22-F23 (PR #64) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_report_schedules_f23" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "scheduleName" TEXT NOT NULL,
    "cronExpr" TEXT NOT NULL,
    "embedJwtId" TEXT,
    "embedExpiresAt" TIMESTAMP(3),
    "tokenHmac" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_report_schedules_f23_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "fmgmake_report_schedules_f23_tenantId_dashboardId_status_idx" ON "fmgmake_report_schedules_f23"("tenantId", "dashboardId", "status");
