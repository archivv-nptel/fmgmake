-- R22-F35 (PR #76) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_autonomous_agent_runs_f35" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "domainGoal" TEXT NOT NULL,
  "maxSteps" INTEGER NOT NULL,
  "executedSteps" INTEGER NOT NULL,
  "stateGraphJson" JSONB NOT NULL,
  "terminationReason" TEXT NOT NULL,
  "spinUpLatencyMs" INTEGER NOT NULL,
  "traceHashHex" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "degradedFallback" BOOLEAN NOT NULL DEFAULT FALSE,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_autonomous_agent_runs_f35_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_autonomous_agent_runs_f35_tenant_created_idx"
  ON "fmgmake_autonomous_agent_runs_f35" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_autonomous_agent_runs_f35_tenant_status_idx"
  ON "fmgmake_autonomous_agent_runs_f35" ("tenantId", "status");
