-- R22-F45 (PR #86) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_conversational_form_sessions_f45" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "respondentId" TEXT NOT NULL,
  "formId" TEXT NOT NULL,
  "slotKey" TEXT NOT NULL,
  "turnCount" INTEGER NOT NULL,
  "parsedValue" TEXT,
  "fsmState" TEXT NOT NULL,
  "fallbackStructured" BOOLEAN NOT NULL DEFAULT FALSE,
  "sessionDigestHex" TEXT NOT NULL,
  "cloudEventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_conversational_form_sessions_f45_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_conversational_form_sessions_f45_tenant_created_idx"
  ON "fmgmake_conversational_form_sessions_f45" ("tenantId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_conversational_form_sessions_f45_tenant_resp_idx"
  ON "fmgmake_conversational_form_sessions_f45" ("tenantId", "respondentId");
