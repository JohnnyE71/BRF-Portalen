-- BRF-140: Building Image Discovery - kandidatmodell för bilder extraherade
-- ur redan importerade dokument. Skriven för hand och applicerad via
-- `prisma db execute` + `prisma migrate resolve --applied` eftersom
-- shadow-databasreplay av HELA migrationshistoriken misslyckas på en
-- redan känd, orelaterad historisk migration (20260908090000_brf_059_enrichment_run,
-- se dess egen kommentar) - detta är en genväg runt ett redan existerande
-- repo-tillstånd, inte en ändring av det.

-- CreateEnum
CREATE TYPE "BuildingImageClassification" AS ENUM ('LIKELY_BUILDING', 'POSSIBLE_BUILDING', 'NOT_BUILDING', 'UNUSABLE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "BuildingImageCandidateStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'DEFERRED', 'REPLACED');

-- CreateTable
CREATE TABLE "building_image_candidate" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "image_hash" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "classification" "BuildingImageClassification" NOT NULL,
    "reason_codes" TEXT[],
    "status" "BuildingImageCandidateStatus" NOT NULL DEFAULT 'PENDING',
    "source_reference_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "review_note" TEXT,
    "replaced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "building_image_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "building_image_candidate_document_id_page_number_image_ha_key" ON "building_image_candidate"("document_id", "page_number", "image_hash");

-- CreateIndex
CREATE INDEX "building_image_candidate_brf_id_status_idx" ON "building_image_candidate"("brf_id", "status");

-- AddForeignKey
ALTER TABLE "building_image_candidate" ADD CONSTRAINT "building_image_candidate_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_image_candidate" ADD CONSTRAINT "building_image_candidate_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_image_candidate" ADD CONSTRAINT "building_image_candidate_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE SET NULL ON UPDATE CASCADE;
