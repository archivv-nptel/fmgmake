-- R22-F28 (PR #69) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_graph_sync_entities_f28" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "sourceDocumentId" TEXT NOT NULL,
  "entityKey" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "neighborsJson" JSONB NOT NULL,
  "hopDepth" INTEGER NOT NULL,
  "retrievalMode" TEXT NOT NULL,
  "queryLatencyMs" INTEGER NOT NULL,
  "contextDigestHex" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_graph_sync_entities_f28_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_graph_sync_entities_f28_tenant_created_idx"
  ON "fmgmake_graph_sync_entities_f28" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_graph_sync_entities_f28_tenant_entity_idx"
  ON "fmgmake_graph_sync_entities_f28" ("tenantId", "entityKey");
