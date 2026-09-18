-- BRF-054: jobbstatus/progress för bulk-godkännande av säkra BrfCandidate.
-- Ny, minimal run-modell analog med BRF-053 (currentStep/totalSteps/
-- stepName/stepHistory) - medvetet ingen items-tabell, se schema.prisma.

CREATE TYPE "BrfBulkApprovalStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

CREATE TABLE "brf_bulk_approval_run" (
    "id" TEXT NOT NULL,
    "status" "BrfBulkApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "candidate_ids" JSONB NOT NULL,
    "current_step" INTEGER,
    "total_steps" INTEGER,
    "step_name" TEXT,
    "step_history" JSONB,
    "total_items" INTEGER NOT NULL DEFAULT 0,
    "processed_items" INTEGER NOT NULL DEFAULT 0,
    "failed_items" INTEGER NOT NULL DEFAULT 0,
    "current_item_label" TEXT,
    "results" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "error_message" TEXT,

    CONSTRAINT "brf_bulk_approval_run_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "brf_bulk_approval_run_status_idx" ON "brf_bulk_approval_run"("status");
