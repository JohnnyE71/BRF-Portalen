-- SCB-BRF-146: additiv härdning av SCB-kontaktförhandsgranskningen.
-- (1) ny räknare på ScbContactPreviewRun för poster vars EGET SCB-
--     kommunfält inte matchade den efterfrågade kommunen (defense-in-depth,
--     förväntas normalt vara 0).
-- (2) ny, nullable matchStatus-kolumn på ScbContactPreviewItem
--     (MATCHED/NO_BRF/MUNICIPALITY_CONFLICT/DUPLICATE_ORG_NUMBER).
--     Backfillas för HISTORISKA rader enligt den enda tolkning som var
--     möjlig innan denna sprint fanns: brf_id satt -> MATCHED, annars ->
--     NO_BRF. Nya rader sätter fältet explicit i applikationskoden.

-- AlterTable
ALTER TABLE "scb_contact_preview_run" ADD COLUMN     "foreign_municipality_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "scb_contact_preview_item" ADD COLUMN     "match_status" TEXT;

-- Backfill (idempotent - påverkar bara redan existerande NULL-rader)
UPDATE "scb_contact_preview_item"
SET "match_status" = CASE WHEN "brf_id" IS NOT NULL THEN 'MATCHED' ELSE 'NO_BRF' END
WHERE "match_status" IS NULL;
