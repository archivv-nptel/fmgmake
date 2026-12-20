-- R22-F03 (PR #44) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeProbingSession" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "surveyId" TEXT NOT NULL,
    "respondentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'active',
    "turnsJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeProbingSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FmgMakeProbingSession_tenantId_surveyId_status_idx"
    ON "FmgMakeProbingSession"("tenantId", "surveyId", "status");
