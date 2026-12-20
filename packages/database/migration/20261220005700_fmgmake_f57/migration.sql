-- R22-F57 (PR #98) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_anomaly_spikes_f57" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "metricKey" TEXT NOT NULL,
  "sampleCount" INTEGER NOT NULL,
  "baselineMean" DOUBLE PRECISION NOT NULL,
  "baselineStdDev" DOUBLE PRECISION NOT NULL,
  "currentScore" DOUBLE PRECISION NOT NULL,
  "zScore" DOUBLE PRECISION NOT NULL,
  "zThreshold" DOUBLE PRECISION NOT NULL DEFAULT 2.5,
  "lowVolumeSuppressed" BOOLEAN NOT NULL DEFAULT false,
  "alertTriggered" BOOLEAN NOT NULL DEFAULT false,
  "severity" TEXT NOT NULL,
  "r38RootCauseBrief" TEXT NOT NULL,
  "digestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_anomaly_spikes_f57_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_anomaly_spikes_f57_tenantId_metricKey_createdAt_idx"
  ON "fmgmake_anomaly_spikes_f57"("tenantId", "metricKey", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_anomaly_spikes_f57_tenantId_createdAt_idx"
  ON "fmgmake_anomaly_spikes_f57"("tenantId", "createdAt");
