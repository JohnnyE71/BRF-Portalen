-- CreateEnum
CREATE TYPE "BrfFieldName" AS ENUM ('NAME', 'MUNICIPALITY', 'CORRESPONDENCE_CARE_OF', 'CORRESPONDENCE_STREET', 'CORRESPONDENCE_POSTAL_CODE', 'CORRESPONDENCE_POSTAL_CITY', 'REGISTERED_AT', 'ORGANISATION_FORM', 'STATUS', 'BUSINESS_DESCRIPTION');

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- AlterTable
ALTER TABLE "brf" ADD COLUMN     "business_description" TEXT,
ADD COLUMN     "organisation_form" TEXT,
ADD COLUMN     "status" TEXT;

-- CreateTable
CREATE TABLE "brf_field_evidence" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "field_name" "BrfFieldName" NOT NULL,
    "value_text" TEXT,
    "value_date" DATE,
    "data_quality" "DataQuality" NOT NULL,
    "source_reference_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT,
    "retracted_at" TIMESTAMP(3),

    CONSTRAINT "brf_field_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "brf_field_evidence_brf_id_field_name_idx" ON "brf_field_evidence"("brf_id", "field_name");

-- CreateIndex
CREATE INDEX "brf_field_evidence_source_reference_id_idx" ON "brf_field_evidence"("source_reference_id");

-- AddForeignKey
ALTER TABLE "brf_field_evidence" ADD CONSTRAINT "brf_field_evidence_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_field_evidence" ADD CONSTRAINT "brf_field_evidence_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_field_evidence" ADD CONSTRAINT "brf_field_evidence_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
