-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DocumentStatus" ADD VALUE 'OCR_REQUIRED';
ALTER TYPE "DocumentStatus" ADD VALUE 'EXTRACTION_FAILED';

-- OBS (handredigerat): Prisma-diffen föreslog här igen (som i BRF-002) att
-- droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt ALTER COLUMN ... DROP DEFAULT på
-- document_text.search_vector - samma kända falska positiv eftersom dessa
-- objekt hanteras utanför Prisma-schemat. Borttaget härifrån.

-- AlterTable
ALTER TABLE "document" ADD COLUMN     "page_count" INTEGER,
ADD COLUMN     "source_id" TEXT;

-- CreateIndex
CREATE INDEX "document_source_id_idx" ON "document"("source_id");

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "source"("id") ON DELETE SET NULL ON UPDATE CASCADE;
