-- R22-F29 (PR #70) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_audio_media_sessions_f29" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "languageCode" TEXT NOT NULL,
  "voiceProfile" TEXT NOT NULL,
  "codec" TEXT NOT NULL,
  "vadEndpointMs" INTEGER NOT NULL,
  "ttfaLatencyMs" INTEGER NOT NULL,
  "chunkCount" INTEGER NOT NULL,
  "commandIntent" TEXT,
  "streamChecksumHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_audio_media_sessions_f29_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_audio_media_sessions_f29_tenant_created_idx"
  ON "fmgmake_audio_media_sessions_f29" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_audio_media_sessions_f29_tenant_lang_idx"
  ON "fmgmake_audio_media_sessions_f29" ("tenantId", "languageCode");
