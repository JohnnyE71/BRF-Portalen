-- CreateEnum
CREATE TYPE "BrfPopulationRunMode" AS ENUM ('DISCOVERY', 'PREVIEW');

-- CreateEnum
CREATE TYPE "BrfPopulationRunSampleKind" AS ENUM ('MATCH', 'ERROR');

-- AlterEnum
ALTER TYPE "BrfPopulationRunStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "brf_population_discovery_run" ADD COLUMN     "cancel_requested_at" TIMESTAMP(3),
ADD COLUMN     "catalog_entries_found" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "catalog_pages_fetched" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "detail_pages_attempted" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "detail_pages_failed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "detail_pages_succeeded" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "duplicates_removed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "http_404" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "hub_links_excluded" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mode" "BrfPopulationRunMode" NOT NULL DEFAULT 'DISCOVERY',
ADD COLUMN     "municipality_code" TEXT,
ADD COLUMN     "municipality_name" TEXT,
ADD COLUMN     "other_http_errors" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "parse_errors" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "redirect_failures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "timeouts" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "brf_population_run_sample" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "kind" "BrfPopulationRunSampleKind" NOT NULL,
    "match_result" TEXT,
    "error_category" TEXT,
    "name" TEXT,
    "organisation_number" TEXT,
    "source_url" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brf_population_run_sample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "brf_population_run_sample_run_id_kind_idx" ON "brf_population_run_sample"("run_id", "kind");

-- CreateIndex
CREATE INDEX "brf_population_discovery_run_mode_scope_value_idx" ON "brf_population_discovery_run"("mode", "scope_value");

-- AddForeignKey
ALTER TABLE "brf_population_run_sample" ADD CONSTRAINT "brf_population_run_sample_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "brf_population_discovery_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- BRF-019J DEL 2: HÅRT backend-invariant, verkställt på databasnivå (inte
-- bara i applikationskoden) - en BrfCandidate får ALDRIG referera en
-- BrfPopulationDiscoveryRun med mode='PREVIEW'. Preview är och förblir
-- read-only (§DEL 22); denna trigger garanterar det oavsett framtida
-- applikationsbuggar, inte bara dagens BrfPopulationDiscoveryService-kod.
CREATE OR REPLACE FUNCTION brf_019j_prevent_preview_run_candidates()
RETURNS trigger AS $$
BEGIN
  IF NEW.discovered_in_run_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM "brf_population_discovery_run"
    WHERE id = NEW.discovered_in_run_id AND mode = 'PREVIEW'
  ) THEN
    RAISE EXCEPTION 'BrfCandidate (id=%) kan inte kopplas till en PREVIEW-korning (run id=%) - preview ar read-only.', NEW.id, NEW.discovered_in_run_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_brf_019j_prevent_preview_run_candidates ON "brf_candidate";
CREATE TRIGGER trg_brf_019j_prevent_preview_run_candidates
BEFORE INSERT OR UPDATE OF discovered_in_run_id ON "brf_candidate"
FOR EACH ROW EXECUTE FUNCTION brf_019j_prevent_preview_run_candidates();

