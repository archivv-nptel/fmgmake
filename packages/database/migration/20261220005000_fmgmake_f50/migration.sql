-- R22-F50 (PR #91) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_maxdiff_studies_f50" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "studyId" TEXT NOT NULL,
  "taskCount" INTEGER NOT NULL,
  "utilityScoresJson" JSONB NOT NULL,
  "calcLatencyMs" INTEGER NOT NULL,
  "studyDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_maxdiff_studies_f50_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_maxdiff_studies_f50_tenant_created_idx"
  ON "fmgmake_maxdiff_studies_f50" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_maxdiff_studies_f50_tenant_study_idx"
  ON "fmgmake_maxdiff_studies_f50" ("tenantId", "studyId");
