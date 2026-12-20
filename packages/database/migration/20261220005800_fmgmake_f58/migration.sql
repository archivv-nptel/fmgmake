-- R22-F58 (PR #99) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_voc_ingest_records_f58" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sourceChannel" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "normalizedScore100" DOUBLE PRECISION NOT NULL,
  "canonicalBody" TEXT NOT NULL,
  "authorHandle" TEXT NOT NULL,
  "schemaDriftAdapted" BOOLEAN NOT NULL DEFAULT false,
  "sourceAttribution" TEXT NOT NULL,
  "dedupeDigestSha256" TEXT NOT NULL,
  "r38R24EnvelopeJson" JSONB NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_voc_ingest_records_f58_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_voc_ingest_records_f58_tenantId_sourceChannel_externalId_key"
  ON "fmgmake_voc_ingest_records_f58"("tenantId", "sourceChannel", "externalId");

CREATE INDEX IF NOT EXISTS "fmgmake_voc_ingest_records_f58_tenantId_sourceChannel_createdAt_idx"
  ON "fmgmake_voc_ingest_records_f58"("tenantId", "sourceChannel", "createdAt");
