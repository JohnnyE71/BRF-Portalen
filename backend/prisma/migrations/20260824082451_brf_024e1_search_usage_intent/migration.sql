-- BRF-024E1 DEL 19: nullable, additiv intent-kolumn på search_provider_usage
-- - skiljer OFFICIAL_WEBSITE (Steg 2) från ANNUAL_REPORT_EXTERNAL (Steg 4)
-- usage på aggregerad nivå. Äldre rader (BRF-024E0) förblir null.

-- AlterTable
ALTER TABLE "search_provider_usage" ADD COLUMN     "intent" TEXT;

-- CreateIndex
CREATE INDEX "search_provider_usage_intent_idx" ON "search_provider_usage"("intent");
