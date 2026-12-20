-- R22-F02 (PR #43) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeMicroSurvey" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "routePattern" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL,
    "cooldownSec" INTEGER NOT NULL DEFAULT 86400,
    "sampleRate" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeMicroSurvey_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FmgMakeMicroSurvey_tenantId_active_idx"
    ON "FmgMakeMicroSurvey"("tenantId", "active");

CREATE TABLE IF NOT EXISTS "FmgMakeMicroSurveyExposure" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "surveyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastShownAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeMicroSurveyExposure_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeMicroSurveyExposure_tenantId_surveyId_userId_key"
    ON "FmgMakeMicroSurveyExposure"("tenantId", "surveyId", "userId");

CREATE INDEX IF NOT EXISTS "FmgMakeMicroSurveyExposure_tenantId_userId_idx"
    ON "FmgMakeMicroSurveyExposure"("tenantId", "userId");
