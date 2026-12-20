-- R22-F49 (PR #90) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_ex_pulse_rollups_f49" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "teamUnitId" TEXT NOT NULL,
  "effectiveUnitId" TEXT NOT NULL,
  "respondentCount" INTEGER NOT NULL,
  "rolledUpToParent" BOOLEAN NOT NULL DEFAULT FALSE,
  "avgEngagementScore" DOUBLE PRECISION NOT NULL,
  "encryptedNotesB64" TEXT NOT NULL,
  "anonymityDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_ex_pulse_rollups_f49_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_ex_pulse_rollups_f49_tenant_created_idx"
  ON "fmgmake_ex_pulse_rollups_f49" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_ex_pulse_rollups_f49_tenant_unit_idx"
  ON "fmgmake_ex_pulse_rollups_f49" ("tenantId", "effectiveUnitId");
