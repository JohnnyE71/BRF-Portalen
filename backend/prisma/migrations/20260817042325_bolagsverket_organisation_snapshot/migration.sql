-- BRF-005C: separat BolagsverketOrganisation-snapshot (extern myndighetsdata,
-- HELT SKILD från Brf) + BolagsverketBulkImportRun. Se schema.prisma för
-- den fullständiga arkitekturmotiveringen.

-- CreateEnum
CREATE TYPE "BolagsverketBulkImportStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- CreateTable
CREATE TABLE "bolagsverket_organisation" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "organisation_number" TEXT NOT NULL,
    "name" TEXT,
    "organisation_form" TEXT,
    "status" TEXT,
    "business_description" TEXT,
    "correspondence_care_of" TEXT,
    "correspondence_street" TEXT,
    "correspondence_postal_code" TEXT,
    "correspondence_postal_city" TEXT,
    "registered_at" DATE,
    "fetched_at" TIMESTAMP(3) NOT NULL,
    "source_reference_id" TEXT,

    CONSTRAINT "bolagsverket_organisation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bolagsverket_bulk_import_run" (
    "id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "status" "BolagsverketBulkImportStatus" NOT NULL DEFAULT 'RUNNING',
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "checked_count" INTEGER NOT NULL DEFAULT 0,
    "imported_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "bolagsverket_bulk_import_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bolagsverket_organisation_brf_id_key" ON "bolagsverket_organisation"("brf_id");

-- AddForeignKey
ALTER TABLE "bolagsverket_organisation" ADD CONSTRAINT "bolagsverket_organisation_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bolagsverket_organisation" ADD CONSTRAINT "bolagsverket_organisation_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE SET NULL ON UPDATE CASCADE;
