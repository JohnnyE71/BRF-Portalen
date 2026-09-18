-- BRF-100: Deep Check - fullständig kontroll av EN enskild BRF.
--
-- Egen run-modell, INTE en återanvändning av brf_enrichment_run. Motivering:
-- enrichment är steg-major över många BRF medan Deep Check är BRF-major över
-- ett objekt, och EnrichmentJobService kör en GLOBAL updateMany() över alla
-- PENDING/RUNNING-rader i sin tabell vid varje processomstart (orphan
-- recovery). Delad tabell hade fått de två tjänsterna att reapa varandras
-- körningar.
--
-- Rent additiv migration: ingen befintlig tabell, kolumn eller rad ändras.

CREATE TYPE "BrfDeepCheckRunStatus" AS ENUM (
  'PENDING',
  'RUNNING',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED'
);

CREATE TYPE "BrfDeepCheckStep" AS ENUM (
  'IDENTITY',
  'BOLAGSVERKET',
  'SCB',
  'EXISTING_SOURCES',
  'WEBSITE',
  'MANAGER',
  'BROKER',
  'ANNUAL_REPORTS',
  'BOARD',
  'CONTACT',
  'TELECOM',
  'COMPARISON'
);

CREATE TABLE "brf_deep_check_run" (
  "id" TEXT NOT NULL,
  "status" "BrfDeepCheckRunStatus" NOT NULL DEFAULT 'PENDING',
  "brf_id" TEXT,
  "input_organisation_number" TEXT,
  "input_raw" TEXT,
  "current_step" INTEGER,
  "total_steps" INTEGER,
  "step_name" "BrfDeepCheckStep",
  "step_history" JSONB,
  "external_request_count" INTEGER NOT NULL DEFAULT 0,
  "requests_by_category" JSONB,
  "errors" JSONB,
  "warnings" JSONB,
  "summary" JSONB,
  "result" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "started_at" TIMESTAMP(3),
  "updated_at" TIMESTAMP(3) NOT NULL,
  "completed_at" TIMESTAMP(3),
  "cancel_requested_at" TIMESTAMP(3),
  "error_message" TEXT,
  "heartbeat_at" TIMESTAMP(3),
  "owner_instance_id" TEXT,

  CONSTRAINT "brf_deep_check_run_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "brf_deep_check_run_brf_id_idx" ON "brf_deep_check_run"("brf_id");
CREATE INDEX "brf_deep_check_run_status_idx" ON "brf_deep_check_run"("status");
CREATE INDEX "brf_deep_check_run_completed_at_idx" ON "brf_deep_check_run"("completed_at");

ALTER TABLE "brf_deep_check_run"
  ADD CONSTRAINT "brf_deep_check_run_brf_id_fkey"
  FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
