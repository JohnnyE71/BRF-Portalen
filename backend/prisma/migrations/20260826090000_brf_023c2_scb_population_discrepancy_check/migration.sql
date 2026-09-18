-- BRF-023C2 DEL 7: minsta additiva modell för verifierade
-- populationsavvikelse-kontroller (PORTAL_ONLY/CANDIDATE_ONLY) - rör
-- ingen befintlig tabell/rad, ersätter ENDAST den tidigare hårdkodade
-- KNOWN_PORTAL_ONLY_REASONS-tabellen i kod.
CREATE TABLE "scb_population_discrepancy_check" (
    "id" TEXT NOT NULL,
    "organisation_number" TEXT NOT NULL,
    "municipality_code" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "source_reference_id" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scb_population_discrepancy_check_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "scb_population_discrepancy_check_organisation_number_munici_idx" ON "scb_population_discrepancy_check"("organisation_number", "municipality_code", "checked_at");
