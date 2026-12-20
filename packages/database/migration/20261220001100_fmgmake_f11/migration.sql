-- R22-F11 (PR #52) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_telemetry_slo_windows_f11" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "isError" BOOLEAN NOT NULL DEFAULT false,
    "costUsdMicros" INTEGER NOT NULL DEFAULT 0,
    "sampled" BOOLEAN NOT NULL DEFAULT true,
    "samplingReason" TEXT NOT NULL,
    "digestHmac" TEXT NOT NULL,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_telemetry_slo_windows_f11_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_telemetry_slo_windows_f11_tenantId_traceId_key" ON "fmgmake_telemetry_slo_windows_f11"("tenantId", "traceId");

CREATE INDEX IF NOT EXISTS "fmgmake_telemetry_slo_windows_f11_tenantId_serviceName_createdAt_idx" ON "fmgmake_telemetry_slo_windows_f11"("tenantId", "serviceName", "createdAt");
