-- BRF-130: Physical Building & Map Integration
-- Genererad via `prisma migrate diff` mot LIVE-databasen (samma shadow-DB-
-- begransning som BRF-129s migration, se docs/ARCHITECTURE.md). En orelaterad
-- rad (`ALTER TABLE document_text ALTER COLUMN search_vector DROP DEFAULT`),
-- som speglar en forbefintlig, orelaterad drift, ar MEDVETET UTELAMNAD.

-- AlterTable
ALTER TABLE "brf_building" ADD COLUMN     "construction_year" INTEGER,
ADD COLUMN     "is_main_building" BOOLEAN;

-- AlterTable
ALTER TABLE "brf_property" ADD COLUMN     "centroid_lat" DOUBLE PRECISION,
ADD COLUMN     "centroid_lng" DOUBLE PRECISION;
