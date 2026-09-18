-- BRF-113A: persistent audit för dokumentinkorgens preview-/importförsök
-- CreateEnum
CREATE TYPE "DocumentImportAttemptStatus" AS ENUM ('STARTED', 'READY', 'BLOCKED', 'CONFLICT', 'ERROR', 'EXPIRED', 'CANCELLED', 'COMMITTED', 'ALREADY_EXISTS');

-- CreateEnum
CREATE TYPE "DocumentImportInputMode" AS ENUM ('MANUAL_UPLOAD', 'SERVER_FETCH');

-- CreateTable
CREATE TABLE "document_import_attempt" (
    "id" TEXT NOT NULL,
    "candidate_id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "organisation_number" TEXT,
    "input_mode" "DocumentImportInputMode" NOT NULL,
    "document_type_expected" "DocumentType",
    "fiscal_year_expected" INTEGER,
    "original_file_name" TEXT,
    "file_size_bytes" INTEGER,
    "file_hash" TEXT,
    "source_kind" TEXT NOT NULL,
    "provider" TEXT,
    "discovery_method" "DiscoveryMethod" NOT NULL,
    "source_page_url" TEXT,
    "document_url" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "status" "DocumentImportAttemptStatus" NOT NULL DEFAULT 'STARTED',
    "identified_organisation_number" TEXT,
    "identified_brf_match" BOOLEAN,
    "identified_document_type" "DocumentType",
    "identified_fiscal_year" INTEGER,
    "identified_fiscal_year_basis" TEXT,
    "identity_verdict" TEXT,
    "year_verdict" TEXT,
    "document_type_verdict" TEXT,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "blockers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "block_code" TEXT,
    "duplicate_status" TEXT,
    "duplicate_document_id" TEXT,
    "preview_id_hash" TEXT,
    "preview_expires_at" TIMESTAMP(3),
    "commit_attempted_at" TIMESTAMP(3),
    "commit_result" TEXT,
    "commit_error" TEXT,
    "document_id" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_import_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_import_attempt_candidate_id_idx" ON "document_import_attempt"("candidate_id");

-- CreateIndex
CREATE INDEX "document_import_attempt_brf_id_idx" ON "document_import_attempt"("brf_id");

-- CreateIndex
CREATE INDEX "document_import_attempt_status_idx" ON "document_import_attempt"("status");

-- CreateIndex
CREATE INDEX "document_import_attempt_preview_id_hash_idx" ON "document_import_attempt"("preview_id_hash");

-- CreateIndex
CREATE INDEX "document_import_attempt_started_at_idx" ON "document_import_attempt"("started_at");

-- AddForeignKey
ALTER TABLE "document_import_attempt" ADD CONSTRAINT "document_import_attempt_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "document_candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_import_attempt" ADD CONSTRAINT "document_import_attempt_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_import_attempt" ADD CONSTRAINT "document_import_attempt_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
