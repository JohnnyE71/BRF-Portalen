-- CreateEnum
CREATE TYPE "BrfCandidateVerificationOutcome" AS ENUM ('VERIFIED_BRF', 'NOT_BRF', 'NOT_FOUND', 'IDENTITY_CONFLICT', 'LOOKUP_ERROR', 'NOT_VERIFIABLE');

-- AlterEnum
ALTER TYPE "BrfCandidateStatus" ADD VALUE 'NOT_BRF';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "IdentityEvidenceType" ADD VALUE 'BOLAGSVERKET_VERIFICATION_CONFIRMED';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'BOLAGSVERKET_VERIFICATION_REJECTED';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'BOLAGSVERKET_VERIFICATION_INCONCLUSIVE';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'BOLAGSVERKET_NAME_CONFLICT';

-- OBS (handredigerat, samma kända falska positiv som BRF-002/BRF-004):
-- Prisma-diffen föreslog här att droppa document_text_search_vector_idx,
-- supplier_name_trgm_idx, supplier_alias_alias_trgm_idx samt
-- ALTER COLUMN document_text.search_vector DROP DEFAULT - dessa objekt
-- hanteras utanför Prisma-schemat (tsvector/pg_trgm, GENERATED-kolumn).
-- Borttaget härifrån, ingen ändring gjord mot dessa objekt.

-- AlterTable
ALTER TABLE "brf_candidate" ADD COLUMN     "bolagsverket_name" TEXT,
ADD COLUMN     "bolagsverket_organisation_form" TEXT,
ADD COLUMN     "bolagsverket_organisation_form_kod" TEXT,
ADD COLUMN     "bolagsverket_raw_organisation_number" TEXT,
ADD COLUMN     "name_conflict" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "verification_error_message" TEXT,
ADD COLUMN     "verification_outcome" "BrfCandidateVerificationOutcome",
ADD COLUMN     "verification_source_reference_id" TEXT,
ADD COLUMN     "verified_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "brf_population_discovery_run" ADD COLUMN     "candidates_created" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lookup_errors" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "name_conflicts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "not_brf" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "not_found" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "not_verifiable" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "verification_pending" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "verified_brf" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "brf_candidate_verification_outcome_idx" ON "brf_candidate"("verification_outcome");

-- AddForeignKey
ALTER TABLE "brf_candidate" ADD CONSTRAINT "brf_candidate_verification_source_reference_id_fkey" FOREIGN KEY ("verification_source_reference_id") REFERENCES "source_reference"("id") ON DELETE SET NULL ON UPDATE CASCADE;
