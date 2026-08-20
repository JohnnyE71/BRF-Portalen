-- CreateEnum
CREATE TYPE "DocumentCandidateStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'IMPORTED', 'FAILED');

-- CreateEnum
CREATE TYPE "DiscoveryMethod" AS ENUM ('BRF_WEBSITE', 'HSB', 'RIKSBYGGEN', 'SEARCH', 'MANUAL', 'OTHER');

-- CreateEnum
CREATE TYPE "DiscoveryRunStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- OBS: Prisma diff-motorn föreslog här att droppa document_text_search_vector_idx
-- (GIN-index på generated tsvector-kolumn), supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx (pg_trgm-index) samt att ta bort DEFAULT på
-- search_vector-kolumnen. Dessa objekt hanteras inte av Prisma-schemat
-- (skapade för hand i tidigare migrationer) och ska INTE droppas. Borttaget
-- manuellt, se samma mönster i tidigare sprintar (BRF-002/BRF-003).

-- CreateTable
CREATE TABLE "document_candidate" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "source_page_url" TEXT,
    "source_domain" TEXT NOT NULL,
    "discovered_file_name" TEXT,
    "suggested_document_type" "DocumentType",
    "suggested_fiscal_year" INTEGER,
    "title" TEXT,
    "discovered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discovery_method" "DiscoveryMethod" NOT NULL,
    "status" "DocumentCandidateStatus" NOT NULL DEFAULT 'PENDING',
    "relevance_score" INTEGER,
    "notes" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "imported_document_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discovery_run" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "status" "DiscoveryRunStatus" NOT NULL DEFAULT 'RUNNING',
    "candidates_found" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "discovery_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_candidate_imported_document_id_key" ON "document_candidate"("imported_document_id");

-- CreateIndex
CREATE INDEX "document_candidate_brf_id_idx" ON "document_candidate"("brf_id");

-- CreateIndex
CREATE INDEX "document_candidate_status_idx" ON "document_candidate"("status");

-- CreateIndex
CREATE UNIQUE INDEX "document_candidate_brf_id_url_key" ON "document_candidate"("brf_id", "url");

-- CreateIndex
CREATE INDEX "discovery_run_brf_id_idx" ON "discovery_run"("brf_id");

-- AddForeignKey
ALTER TABLE "document_candidate" ADD CONSTRAINT "document_candidate_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_candidate" ADD CONSTRAINT "document_candidate_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_candidate" ADD CONSTRAINT "document_candidate_imported_document_id_fkey" FOREIGN KEY ("imported_document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discovery_run" ADD CONSTRAINT "discovery_run_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
