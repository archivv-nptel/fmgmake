-- R22-F10 (PR #51) Production PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "FmgMakeAiRoutingTrace" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "tokensUsed" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "dlpRedactions" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FmgMakeAiRoutingTrace_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FmgMakeAiRoutingTrace_tenantId_createdAt_idx"
    ON "FmgMakeAiRoutingTrace"("tenantId", "createdAt");

CREATE TABLE IF NOT EXISTS "FmgMakeAiTokenBudget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "monthlyLimit" INTEGER NOT NULL,
    "tokensUsed" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FmgMakeAiTokenBudget_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FmgMakeAiTokenBudget_tenantId_key"
    ON "FmgMakeAiTokenBudget"("tenantId");
