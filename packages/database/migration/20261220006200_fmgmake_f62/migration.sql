-- R22-F62 (PR #103) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_longitudinal_diffs_f62" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "patientKey" TEXT NOT NULL,
  "instrument" TEXT NOT NULL,
  "baselineScore" DOUBLE PRECISION NOT NULL,
  "day30Score" DOUBLE PRECISION,
  "day90Score" DOUBLE PRECISION,
  "day30Delta" DOUBLE PRECISION,
  "day90Delta" DOUBLE PRECISION,
  "dropoutDetected" BOOLEAN NOT NULL DEFAULT false,
  "r25ReminderScheduled" BOOLEAN NOT NULL DEFAULT false,
  "encryptedNotesCipher" TEXT NOT NULL,
  "encryptedNotesIv" TEXT NOT NULL,
  "hipaaBaaEnforced" BOOLEAN NOT NULL DEFAULT true,
  "digestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_longitudinal_diffs_f62_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_longitudinal_diffs_f62_tenantId_patientKey_instrument_key"
  ON "fmgmake_longitudinal_diffs_f62"("tenantId", "patientKey", "instrument");

CREATE INDEX IF NOT EXISTS "fmgmake_longitudinal_diffs_f62_tenantId_createdAt_idx"
  ON "fmgmake_longitudinal_diffs_f62"("tenantId", "createdAt");
