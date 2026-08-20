-- CreateEnum
CREATE TYPE "BolagsverketCheckOutcome" AS ENUM ('NO_DIFFERENCE', 'HAS_DIFFERENT', 'HAS_REMOTE_ONLY', 'HAS_LOCAL_ONLY_ONLY', 'IDENTITY_CONFLICT', 'CHECK_FAILED');

-- CreateEnum
CREATE TYPE "BolagsverketBulkCheckStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- CreateTable
CREATE TABLE "bolagsverket_check_result" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "last_attempted_at" TIMESTAMP(3) NOT NULL,
    "last_succeeded_at" TIMESTAMP(3),
    "outcome" "BolagsverketCheckOutcome" NOT NULL,
    "differing_field_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "bolagsverket_check_result_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bolagsverket_bulk_check_run" (
    "id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "status" "BolagsverketBulkCheckStatus" NOT NULL DEFAULT 'RUNNING',
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "checked_count" INTEGER NOT NULL DEFAULT 0,
    "succeeded_count" INTEGER NOT NULL DEFAULT 0,
    "needs_review_count" INTEGER NOT NULL DEFAULT 0,
    "no_difference_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "bolagsverket_bulk_check_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bolagsverket_check_result_brf_id_key" ON "bolagsverket_check_result"("brf_id");

-- CreateIndex
CREATE INDEX "bolagsverket_check_result_outcome_idx" ON "bolagsverket_check_result"("outcome");

-- AddForeignKey
ALTER TABLE "bolagsverket_check_result" ADD CONSTRAINT "bolagsverket_check_result_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
