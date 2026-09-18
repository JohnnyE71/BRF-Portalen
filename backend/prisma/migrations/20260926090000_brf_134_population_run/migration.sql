-- BRF-134: Controlled Physical Identity Population (orkestrering av
-- BRF-131/132 reverification-runners).
-- Genererad via `prisma migrate diff` mot LIVE-databasen (samma tekniska
-- procedur som BRF-129/130/133 - shadow-DB-replay av äldre migrationer
-- misslyckas i denna miljö, se docs/ARCHITECTURE.md "Migrationer"). En
-- orelaterad rad (`ALTER TABLE document_text ALTER COLUMN search_vector
-- DROP DEFAULT`), som bara speglar en förbefintlig, orelaterad drift mellan
-- databasen och schema.prisma, är MEDVETET UTELÄMNAD här.

-- CreateEnum
CREATE TYPE "PopulationRunMode" AS ENUM ('ADDRESS_BASED', 'REGISTER_UNIT_BASED');

-- CreateEnum
CREATE TYPE "PopulationRunStatus" AS ENUM ('PREPARED', 'DRY_RUN_COMPLETED', 'SAFETY_BLOCKED', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "PopulationRunTargetStatus" AS ENUM ('PENDING', 'DRY_RUN_DONE', 'APPLY_DONE');

-- CreateTable
CREATE TABLE "population_run" (
    "id" TEXT NOT NULL,
    "mode" "PopulationRunMode" NOT NULL,
    "status" "PopulationRunStatus" NOT NULL DEFAULT 'PREPARED',
    "batchSize" INTEGER NOT NULL,
    "targetCount" INTEGER NOT NULL,
    "processedCount" INTEGER NOT NULL DEFAULT 0,
    "enrichmentCount" INTEGER NOT NULL DEFAULT 0,
    "structuralCount" INTEGER NOT NULL DEFAULT 0,
    "conflictCount" INTEGER NOT NULL DEFAULT 0,
    "noChangeCount" INTEGER NOT NULL DEFAULT 0,
    "unavailableCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "safetyEvaluation" JSONB,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dryRunCompletedAt" TIMESTAMP(3),
    "applyStartedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "population_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "population_run_target" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "eligibility_reason" TEXT,
    "status" "PopulationRunTargetStatus" NOT NULL DEFAULT 'PENDING',
    "dry_run_classification" TEXT,
    "dry_run_reason" TEXT,
    "apply_classification" TEXT,
    "apply_reason" TEXT,
    "applied" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "dry_run_at" TIMESTAMP(3),
    "applied_at" TIMESTAMP(3),

    CONSTRAINT "population_run_target_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "population_run_mode_status_idx" ON "population_run"("mode", "status");

-- CreateIndex
CREATE INDEX "population_run_createdAt_idx" ON "population_run"("createdAt");

-- CreateIndex
CREATE INDEX "population_run_target_run_id_status_idx" ON "population_run_target"("run_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "population_run_target_run_id_brf_id_key" ON "population_run_target"("run_id", "brf_id");

-- AddForeignKey
ALTER TABLE "population_run_target" ADD CONSTRAINT "population_run_target_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "population_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "population_run_target" ADD CONSTRAINT "population_run_target_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
