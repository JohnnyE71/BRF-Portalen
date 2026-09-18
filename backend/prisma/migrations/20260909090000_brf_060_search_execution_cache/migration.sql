-- CreateEnum
CREATE TYPE "SearchExecutionStatus" AS ENUM ('RUNNING', 'SUCCESS', 'NO_RESULT', 'FAILED');

-- CreateTable
CREATE TABLE "search_execution_cache" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "status" "SearchExecutionStatus" NOT NULL,
    "requests_used" INTEGER NOT NULL DEFAULT 0,
    "result_data" JSONB,
    "error_message" TEXT,
    "claimed_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "search_execution_cache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "search_execution_cache_fingerprint_key" ON "search_execution_cache"("fingerprint");

-- CreateIndex
CREATE INDEX "search_execution_cache_brf_id_idx" ON "search_execution_cache"("brf_id");

-- CreateIndex
CREATE INDEX "search_execution_cache_status_idx" ON "search_execution_cache"("status");
