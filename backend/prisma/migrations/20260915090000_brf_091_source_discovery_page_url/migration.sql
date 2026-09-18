-- BRF-091 DEL 1/2/6: separerar den DIREKTA dokument-URL:en (Source.url,
-- oförändrad) från URL:en till SIDAN där länken hittades
-- (Source.discoveryPageUrl, NY) - två aldrig sammanblandade begrepp.
-- Additiv, nullable, bakåtkompatibel - ingen befintlig rad påverkas,
-- ingen DROP/TRUNCATE/constraint som gör en legacy-rad ogiltig.

-- AlterTable
ALTER TABLE "source" ADD COLUMN "discovery_page_url" TEXT;
