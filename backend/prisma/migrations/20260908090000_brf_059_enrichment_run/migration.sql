-- NOTE: CreateEnum(BrfEnrichmentRunStatus/BrfEnrichmentStep) och
-- AlterEnum(DiscoveryMethod ADD VALUE 'SVENSKBRF') applicerades redan mot
-- databasen i ett tidigare, delvis misslyckat körningsförsök av denna
-- migration (som avbröts av en orelaterad, ogiltig DROP DEFAULT-sats mot en
-- genererad kolumn - borttagen härifrån). Dessa tre DDL-satser är därför
-- MEDVETET UTELÄMNADE här (skulle ge "already exists") - kvar är bara det
-- som faktiskt återstår att skapa.

-- CreateTable
CREATE TABLE "brf_enrichment_run" (
    "id" TEXT NOT NULL,
    "status" "BrfEnrichmentRunStatus" NOT NULL DEFAULT 'PENDING',
    "brf_ids" JSONB NOT NULL,
    "selection_label" TEXT,
    "current_step" INTEGER,
    "total_steps" INTEGER,
    "step_name" "BrfEnrichmentStep",
    "step_history" JSONB,
    "total_items" INTEGER NOT NULL DEFAULT 0,
    "processed_items" INTEGER NOT NULL DEFAULT 0,
    "success_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "current_item_label" TEXT,
    "estimated_cost_sek" DOUBLE PRECISION,
    "actual_cost_sek" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "cancel_requested_at" TIMESTAMP(3),
    "error_message" TEXT,

    CONSTRAINT "brf_enrichment_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "brf_enrichment_run_status_idx" ON "brf_enrichment_run"("status");
