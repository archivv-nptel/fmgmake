-- R22-F19 (PR #60) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_onboarding_progress_f19" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "currentStep" TEXT NOT NULL DEFAULT 'welcome',
    "selectedTemplateId" TEXT,
    "importSource" TEXT,
    "importedItemsCount" INTEGER NOT NULL DEFAULT 0,
    "normalizedJson" TEXT NOT NULL DEFAULT '{}',
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_onboarding_progress_f19_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_onboarding_progress_f19_tenantId_userId_key" ON "fmgmake_onboarding_progress_f19"("tenantId", "userId");

CREATE INDEX IF NOT EXISTS "fmgmake_onboarding_progress_f19_tenantId_currentStep_idx" ON "fmgmake_onboarding_progress_f19"("tenantId", "currentStep");
