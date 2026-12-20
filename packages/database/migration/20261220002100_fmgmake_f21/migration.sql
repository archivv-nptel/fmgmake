-- R22-F21 (PR #62) Production PostgreSQL Migration

-- CreateTable
CREATE TABLE IF NOT EXISTS "fmgmake_perf_benchmark_runs_f21" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "baselineP95Ms" INTEGER NOT NULL,
    "optimizedP95Ms" INTEGER NOT NULL,
    "reductionPct" DOUBLE PRECISION NOT NULL,
    "coalescedRequests" INTEGER NOT NULL DEFAULT 0,
    "cacheHit" BOOLEAN NOT NULL DEFAULT false,
    "degradedBypass" BOOLEAN NOT NULL DEFAULT false,
    "cloudEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fmgmake_perf_benchmark_runs_f21_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "fmgmake_perf_benchmark_runs_f21_tenantId_cacheKey_createdAt_idx" ON "fmgmake_perf_benchmark_runs_f21"("tenantId", "cacheKey", "createdAt");
