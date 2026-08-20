-- CreateEnum
CREATE TYPE "BrfPopulationSource" AS ENUM ('BULK_FILE', 'SVENSKBRF_DIRECTORY', 'MANUAL');

-- CreateEnum
CREATE TYPE "BrfPopulationScopeType" AS ENUM ('MUNICIPALITY');

-- CreateEnum
CREATE TYPE "BrfPopulationRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "BrfCandidateStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'DUPLICATE', 'IMPORTED', 'IDENTITY_CONFLICT');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "IdentityEvidenceType" ADD VALUE 'STRUCTURED_ORGANISATION_NUMBER';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'STRUCTURED_ORGANISATION_FORM_BRF';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'STRUCTURED_MUNICIPALITY_MATCH';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'STRUCTURED_NAME_MATCH';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'STRUCTURED_ADDRESS_MATCH';

-- OBS: Prisma migrate diff föreslår återkommande att droppa
-- document_text_search_vector_idx/supplier_*_trgm_idx samt att ta bort
-- DEFAULT på document_text.search_vector. Detta är kända falska positiv
-- (tsvector-triggern/pg_trgm-indexen skapades utanför Prismas schemaspår i
-- en tidigare sprint) - borttaget här igen, samma etablerade konvention som
-- alla tidigare migrationer i detta projekt.

-- CreateTable
CREATE TABLE "brf_population_discovery_run" (
    "id" TEXT NOT NULL,
    "source" "BrfPopulationSource" NOT NULL,
    "scope_type" "BrfPopulationScopeType" NOT NULL DEFAULT 'MUNICIPALITY',
    "scope_value" TEXT NOT NULL,
    "status" "BrfPopulationRunStatus" NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "total_source_records" INTEGER NOT NULL DEFAULT 0,
    "total_brf_records" INTEGER NOT NULL DEFAULT 0,
    "exact_matches" INTEGER NOT NULL DEFAULT 0,
    "new_candidates" INTEGER NOT NULL DEFAULT 0,
    "conflicts" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "brf_population_discovery_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brf_candidate" (
    "id" TEXT NOT NULL,
    "organisation_number" TEXT,
    "name" TEXT NOT NULL,
    "organisation_form" TEXT,
    "municipality" TEXT,
    "municipality_code" TEXT,
    "county" TEXT,
    "address" TEXT,
    "postal_code" TEXT,
    "city" TEXT,
    "registration_date" TIMESTAMP(3),
    "source_status" TEXT,
    "identity_confidence" "IdentityConfidence" NOT NULL DEFAULT 'LOW',
    "candidate_status" "BrfCandidateStatus" NOT NULL DEFAULT 'PENDING',
    "discovered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discovered_in_run_id" TEXT,
    "source_reference_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "rejection_reason" TEXT,
    "linked_brf_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brf_candidate_evidence" (
    "id" TEXT NOT NULL,
    "candidate_id" TEXT NOT NULL,
    "type" "IdentityEvidenceType" NOT NULL,
    "detail" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brf_candidate_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "brf_population_discovery_run_scope_type_scope_value_idx" ON "brf_population_discovery_run"("scope_type", "scope_value");

-- CreateIndex
CREATE INDEX "brf_population_discovery_run_status_idx" ON "brf_population_discovery_run"("status");

-- CreateIndex
CREATE INDEX "brf_candidate_candidate_status_idx" ON "brf_candidate"("candidate_status");

-- CreateIndex
CREATE INDEX "brf_candidate_municipality_idx" ON "brf_candidate"("municipality");

-- CreateIndex
CREATE INDEX "brf_candidate_discovered_in_run_id_idx" ON "brf_candidate"("discovered_in_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "brf_candidate_organisation_number_key" ON "brf_candidate"("organisation_number");

-- CreateIndex
CREATE INDEX "brf_candidate_evidence_candidate_id_idx" ON "brf_candidate_evidence"("candidate_id");

-- AddForeignKey
ALTER TABLE "brf_candidate" ADD CONSTRAINT "brf_candidate_discovered_in_run_id_fkey" FOREIGN KEY ("discovered_in_run_id") REFERENCES "brf_population_discovery_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_candidate" ADD CONSTRAINT "brf_candidate_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_candidate" ADD CONSTRAINT "brf_candidate_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_candidate" ADD CONSTRAINT "brf_candidate_linked_brf_id_fkey" FOREIGN KEY ("linked_brf_id") REFERENCES "brf"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_candidate_evidence" ADD CONSTRAINT "brf_candidate_evidence_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "brf_candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
