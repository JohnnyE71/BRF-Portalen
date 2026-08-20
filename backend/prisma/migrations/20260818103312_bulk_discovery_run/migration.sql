-- CreateEnum
CREATE TYPE "BulkDiscoveryType" AS ENUM ('DOCUMENTS', 'EXTERNAL_SOURCES', 'BOTH');

-- CreateEnum
CREATE TYPE "BulkDiscoverySelectionMode" AS ENUM ('ALL', 'SELECTED', 'NEVER_RUN', 'OLDER_THAN_DAYS');

-- CreateEnum
CREATE TYPE "BulkDiscoveryRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BulkDiscoveryItemStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- CreateTable
CREATE TABLE "bulk_discovery_run" (
    "id" TEXT NOT NULL,
    "type" "BulkDiscoveryType" NOT NULL,
    "selection_mode" "BulkDiscoverySelectionMode" NOT NULL,
    "older_than_days" INTEGER,
    "status" "BulkDiscoveryRunStatus" NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "concurrency" INTEGER NOT NULL DEFAULT 3,
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "pending_count" INTEGER NOT NULL DEFAULT 0,
    "completed_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "document_candidates_found" INTEGER NOT NULL DEFAULT 0,
    "external_source_candidates_found" INTEGER NOT NULL DEFAULT 0,
    "board_contact_findings_found" INTEGER NOT NULL DEFAULT 0,
    "cancel_requested_at" TIMESTAMP(3),
    "error_message" TEXT,

    CONSTRAINT "bulk_discovery_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bulk_discovery_run_item" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "status" "BulkDiscoveryItemStatus" NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "document_candidates_found" INTEGER NOT NULL DEFAULT 0,
    "external_source_candidates_found" INTEGER NOT NULL DEFAULT 0,
    "board_contact_findings_found" INTEGER NOT NULL DEFAULT 0,
    "error_reason" TEXT,

    CONSTRAINT "bulk_discovery_run_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bulk_discovery_run_status_idx" ON "bulk_discovery_run"("status");

-- CreateIndex
CREATE INDEX "bulk_discovery_run_item_run_id_idx" ON "bulk_discovery_run_item"("run_id");

-- CreateIndex
CREATE INDEX "bulk_discovery_run_item_run_id_status_idx" ON "bulk_discovery_run_item"("run_id", "status");

-- CreateIndex
CREATE INDEX "bulk_discovery_run_item_brf_id_idx" ON "bulk_discovery_run_item"("brf_id");

-- CreateIndex
CREATE UNIQUE INDEX "bulk_discovery_run_item_run_id_brf_id_key" ON "bulk_discovery_run_item"("run_id", "brf_id");

-- AddForeignKey
ALTER TABLE "bulk_discovery_run_item" ADD CONSTRAINT "bulk_discovery_run_item_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "bulk_discovery_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bulk_discovery_run_item" ADD CONSTRAINT "bulk_discovery_run_item_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
