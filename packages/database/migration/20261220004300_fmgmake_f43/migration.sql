-- R22-F43 (PR #84) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_behavioral_event_triggers_f43" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "eventName" TEXT NOT NULL,
  "sessionKey" TEXT NOT NULL,
  "surveyId" TEXT NOT NULL,
  "cooldownSeconds" INTEGER NOT NULL,
  "promptTriggered" BOOLEAN NOT NULL,
  "suppressionReason" TEXT,
  "evalLatencyMs" INTEGER NOT NULL,
  "promptSummary" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_behavioral_event_triggers_f43_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_behavioral_event_triggers_f43_tenant_created_idx"
  ON "fmgmake_behavioral_event_triggers_f43" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_behavioral_event_triggers_f43_tenant_session_idx"
  ON "fmgmake_behavioral_event_triggers_f43" ("tenantId", "sessionKey");
