-- R22-F53 (PR #94) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_progressive_profiles_f53" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "answeredQuestionIds" JSONB NOT NULL,
  "traitsJson" JSONB NOT NULL,
  "nextQuestionId" TEXT,
  "profileFillPercent" DOUBLE PRECISION NOT NULL,
  "consentGranted" BOOLEAN NOT NULL,
  "consentVersion" TEXT NOT NULL,
  "consentPurpose" TEXT NOT NULL,
  "r26SyncDigest" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_progressive_profiles_f53_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_progressive_profiles_f53_tenantId_userId_key"
  ON "fmgmake_progressive_profiles_f53"("tenantId", "userId");

CREATE INDEX IF NOT EXISTS "fmgmake_progressive_profiles_f53_tenantId_updatedAt_idx"
  ON "fmgmake_progressive_profiles_f53"("tenantId", "updatedAt");
