-- R22-F67 (PR #108) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_media_consent_clips_f67" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "clipKey" TEXT NOT NULL,
  "mediaType" TEXT NOT NULL,
  "fileSizeBytes" INTEGER NOT NULL,
  "resolutionHeight" INTEGER,
  "compressionProfile" TEXT NOT NULL,
  "compressedApplied" BOOLEAN NOT NULL DEFAULT false,
  "consentGranted" BOOLEAN NOT NULL,
  "encryptedConsentCipher" TEXT NOT NULL,
  "encryptedConsentIv" TEXT NOT NULL,
  "transcriptStatus" TEXT NOT NULL,
  "r24SearchableDigest" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_media_consent_clips_f67_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_media_consent_clips_f67_tenantId_clipKey_key"
  ON "fmgmake_media_consent_clips_f67"("tenantId", "clipKey");

CREATE INDEX IF NOT EXISTS "fmgmake_media_consent_clips_f67_tenantId_createdAt_idx"
  ON "fmgmake_media_consent_clips_f67"("tenantId", "createdAt");
