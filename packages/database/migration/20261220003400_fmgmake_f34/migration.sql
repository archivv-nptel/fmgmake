-- R22-F34 (PR #75) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_mobile_sync_cursors_f34" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "syncCursorSeq" INTEGER NOT NULL,
  "appliedMutationsCount" INTEGER NOT NULL,
  "encryptedPushSubB64" TEXT,
  "serviceWorkerVersion" TEXT NOT NULL,
  "offlineQueueDepth" INTEGER NOT NULL,
  "cursorDigestHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_mobile_sync_cursors_f34_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_mobile_sync_cursors_f34_tenant_created_idx"
  ON "fmgmake_mobile_sync_cursors_f34" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_mobile_sync_cursors_f34_tenant_device_idx"
  ON "fmgmake_mobile_sync_cursors_f34" ("tenantId", "deviceId");
