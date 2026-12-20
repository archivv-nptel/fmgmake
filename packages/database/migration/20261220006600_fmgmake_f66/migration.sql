-- R22-F66 (PR #107) Production PostgreSQL Migration

-- Batch 14 (R22-F66 – R22-F70 | PRs #107 – #111) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_piping_math_evals_f66" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "formulaKey" TEXT NOT NULL,
  "expression" TEXT NOT NULL,
  "pipedTemplate" TEXT NOT NULL,
  "renderedText" TEXT NOT NULL,
  "numericResult" DOUBLE PRECISION,
  "safeFallbackApplied" BOOLEAN NOT NULL DEFAULT false,
  "guardReason" TEXT,
  "digestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_piping_math_evals_f66_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fmgmake_piping_math_evals_f66_tenantId_formulaKey_key"
  ON "fmgmake_piping_math_evals_f66"("tenantId", "formulaKey");

CREATE INDEX IF NOT EXISTS "fmgmake_piping_math_evals_f66_tenantId_createdAt_idx"
  ON "fmgmake_piping_math_evals_f66"("tenantId", "createdAt");
