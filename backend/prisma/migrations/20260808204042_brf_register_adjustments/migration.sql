/*
  Warnings:

  - You are about to drop the column `address_care_of` on the `brf` table. All the data in the column will be lost.
  - You are about to drop the column `address_street` on the `brf` table. All the data in the column will be lost.
  - You are about to drop the column `postal_city` on the `brf` table. All the data in the column will be lost.
  - You are about to drop the column `postal_code` on the `brf` table. All the data in the column will be lost.

*/
-- OBS (handredigerat): Prisma-diffen föreslog här att droppa
-- document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx, samt att köra ALTER COLUMN ... DROP DEFAULT
-- på document_text.search_vector. Dessa objekt hanteras INTE av Prisma-schemat
-- (de skapades för hand i migrationen för BRF-001, se ARCHITECTURE.md) och
-- diffen är en falsk positiv orsakad av att shadow-databasen inte känner till
-- dem. Borttaget härifrån eftersom vi inte vill förlora pg_trgm/GIN-index för
-- fulltextsökning.

-- AlterTable
ALTER TABLE "brf" DROP COLUMN "address_care_of",
DROP COLUMN "address_street",
DROP COLUMN "postal_city",
DROP COLUMN "postal_code",
ADD COLUMN     "correspondence_care_of" TEXT,
ADD COLUMN     "correspondence_postal_city" TEXT,
ADD COLUMN     "correspondence_postal_code" TEXT,
ADD COLUMN     "correspondence_street" TEXT,
ADD COLUMN     "registered_at" DATE,
ADD COLUMN     "source_reference_id" TEXT;

-- CreateIndex
CREATE INDEX "brf_source_reference_id_idx" ON "brf"("source_reference_id");

-- AddForeignKey
ALTER TABLE "brf" ADD CONSTRAINT "brf_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE SET NULL ON UPDATE CASCADE;
