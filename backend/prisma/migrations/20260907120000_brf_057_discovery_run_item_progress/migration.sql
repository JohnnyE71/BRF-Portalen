-- BRF-057 DEL 4: minsta möjliga item-progress för den delade
-- processCandidateRecords()-loopen i BrfPopulationDiscoveryRun. Additiva,
-- default 0/null - påverkar inga befintliga rader/beteenden.
ALTER TABLE "brf_population_discovery_run"
  ADD COLUMN "total_items" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "processed_items" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "current_item_label" TEXT;
