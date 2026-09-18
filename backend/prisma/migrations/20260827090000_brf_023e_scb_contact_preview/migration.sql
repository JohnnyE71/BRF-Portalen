-- CreateTable
CREATE TABLE "scb_contact_preview_run" (
    "id" TEXT NOT NULL,
    "municipality_code" TEXT NOT NULL,
    "municipality_name" TEXT NOT NULL,
    "status" "BrfPopulationRunStatus" NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "cancel_requested_at" TIMESTAMP(3),
    "error_message" TEXT,
    "fetched_at" TIMESTAMP(3),
    "population_total" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "matched_brf_count" INTEGER NOT NULL DEFAULT 0,
    "no_brf_count" INTEGER NOT NULL DEFAULT 0,
    "with_phone_count" INTEGER NOT NULL DEFAULT 0,
    "with_email_count" INTEGER NOT NULL DEFAULT 0,
    "with_both_count" INTEGER NOT NULL DEFAULT 0,
    "without_contact_count" INTEGER NOT NULL DEFAULT 0,
    "new_phone_count" INTEGER NOT NULL DEFAULT 0,
    "new_email_count" INTEGER NOT NULL DEFAULT 0,
    "existing_phone_count" INTEGER NOT NULL DEFAULT 0,
    "existing_email_count" INTEGER NOT NULL DEFAULT 0,
    "different_existing_value_count" INTEGER NOT NULL DEFAULT 0,
    "invalid_phone_count" INTEGER NOT NULL DEFAULT 0,
    "ambiguous_phone_count" INTEGER NOT NULL DEFAULT 0,
    "invalid_email_count" INTEGER NOT NULL DEFAULT 0,
    "technical_errors" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "scb_contact_preview_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scb_contact_preview_item" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "organisation_number" TEXT NOT NULL,
    "scb_name" TEXT NOT NULL,
    "brf_id" TEXT,
    "brf_name" TEXT,
    "phone_original" TEXT,
    "phone_status" TEXT NOT NULL,
    "phone_validity" TEXT,
    "email_original" TEXT,
    "email_status" TEXT NOT NULL,
    "email_validity" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scb_contact_preview_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "scb_contact_preview_run_municipality_code_status_idx" ON "scb_contact_preview_run"("municipality_code", "status");

-- CreateIndex
CREATE INDEX "scb_contact_preview_item_run_id_idx" ON "scb_contact_preview_item"("run_id");

-- CreateIndex
CREATE INDEX "scb_contact_preview_item_brf_id_idx" ON "scb_contact_preview_item"("brf_id");

-- AddForeignKey
ALTER TABLE "scb_contact_preview_item" ADD CONSTRAINT "scb_contact_preview_item_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "scb_contact_preview_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- BRF-023E DEL 10: partiellt unikt index - garanterar på DATABASNIVÅ att en
-- kommun aldrig kan ha två samtidiga PENDING/RUNNING kontaktpreview-
-- körningar, oavsett hur många samtidiga requests som race:ar mot
-- applikationslagrets egen (endast UX-vänliga) findFirst-kontroll.
CREATE UNIQUE INDEX "scb_contact_preview_run_active_municipality_idx"
    ON "scb_contact_preview_run"("municipality_code")
    WHERE "status" IN ('PENDING', 'RUNNING');
