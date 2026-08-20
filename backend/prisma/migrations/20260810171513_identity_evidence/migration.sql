-- CreateEnum
CREATE TYPE "IdentityEvidenceType" AS ENUM ('OFFICIAL_BRF_DOMAIN', 'OFFICIAL_MANAGER_DOMAIN', 'EXACT_BRF_NAME_ON_PAGE', 'EXACT_BRF_NAME_IN_DOCUMENT', 'ORGANISATION_NUMBER_ON_PAGE', 'ORGANISATION_NUMBER_IN_DOCUMENT', 'ORGANISATION_NUMBER_CONFLICT', 'DOCUMENT_YEAR_MATCH', 'DOCUMENT_TYPE_MATCH');

-- CreateEnum
CREATE TYPE "IdentityConfidence" AS ENUM ('VERY_HIGH', 'HIGH', 'MEDIUM', 'LOW', 'CONFLICT');

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- AlterTable
ALTER TABLE "document_candidate" ADD COLUMN     "identity_confidence" "IdentityConfidence" NOT NULL DEFAULT 'LOW',
ADD COLUMN     "pdf_inspected_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "document_candidate_evidence" (
    "id" TEXT NOT NULL,
    "candidate_id" TEXT NOT NULL,
    "type" "IdentityEvidenceType" NOT NULL,
    "detail" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_candidate_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_candidate_evidence_candidate_id_idx" ON "document_candidate_evidence"("candidate_id");

-- CreateIndex
CREATE INDEX "document_candidate_identity_confidence_idx" ON "document_candidate"("identity_confidence");

-- AddForeignKey
ALTER TABLE "document_candidate_evidence" ADD CONSTRAINT "document_candidate_evidence_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "document_candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
