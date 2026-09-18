-- BRF-023B DEL 5/9/11/30: additiva SCB-specifika räknare på den delade
-- BrfPopulationDiscoveryRun-modellen. Alltid 0/false för befintliga
-- SvenskBRF-körningar (default-värden) - rör ingen befintlig rad/kod.
ALTER TABLE "brf_population_discovery_run" ADD COLUMN     "blocked_too_large" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "existing_candidates" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "invalid_org_numbers" INTEGER NOT NULL DEFAULT 0;
