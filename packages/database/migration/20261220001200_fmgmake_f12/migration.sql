-- R22-F12 (PR #53) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_mcp_tool_invocations_f12" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "schemaVersion" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "inputPayloadJson" TEXT NOT NULL,
    "capabilityTokenHash" TEXT NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'executed',
    "approvedBy" TEXT,
    "outputPayloadJson" TEXT,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_mcp_tool_invocations_f12_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "fmgmake_mcp_tool_invocations_f12_tenantId_toolName_status_idx" ON "fmgmake_mcp_tool_invocations_f12"("tenantId", "toolName", "status");

CREATE INDEX IF NOT EXISTS "fmgmake_mcp_tool_invocations_f12_tenantId_createdAt_idx" ON "fmgmake_mcp_tool_invocations_f12"("tenantId", "createdAt");
