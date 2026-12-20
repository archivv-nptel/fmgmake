-- R22-F64 (PR #105) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "fmgmake_closed_loop_slas_f64" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "respondentId" TEXT NOT NULL,
  "r21TicketId" TEXT NOT NULL,
  "assigneeId" TEXT NOT NULL,
  "ticketStatus" TEXT NOT NULL,
  "slaHours" INTEGER NOT NULL DEFAULT 24,
  "resurveyAllowed" BOOLEAN NOT NULL,
  "loopSpamBlocked" BOOLEAN NOT NULL DEFAULT false,
  "r38DraftReply" TEXT NOT NULL,
  "auditDigestSha256" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fmgmake_closed_loop_slas_f64_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "fmgmake_closed_loop_slas_f64_tenantId_respondentId_createdAt_idx"
  ON "fmgmake_closed_loop_slas_f64"("tenantId", "respondentId", "createdAt");

CREATE INDEX IF NOT EXISTS "fmgmake_closed_loop_slas_f64_tenantId_createdAt_idx"
  ON "fmgmake_closed_loop_slas_f64"("tenantId", "createdAt");
