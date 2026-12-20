-- R22-F59 (PR #100) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_matrix_drag_blocks_f59" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "blockKey" TEXT NOT NULL,
  "blockType" TEXT NOT NULL,
  "viewportWidth" INTEGER NOT NULL,
  "renderMode" TEXT NOT NULL,
  "wcagLevel" TEXT NOT NULL DEFAULT 'WCAG_2_2_AA',
  "ariaKeyboardReady" BOOLEAN NOT NULL DEFAULT true,
  "rankingsJson" JSONB NOT NULL,
  "aggregateJson" JSONB NOT NULL,
  "digestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_matrix_drag_blocks_f59_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_matrix_drag_blocks_f59_tenantId_blockKey_key"
  ON "fmgmake_matrix_drag_blocks_f59"("tenantId", "blockKey");

CREATE INDEX IF NOT EXISTS "fmgmake_matrix_drag_blocks_f59_tenantId_createdAt_idx"
  ON "fmgmake_matrix_drag_blocks_f59"("tenantId", "createdAt");
