-- BRF-053: jobbstatus/progress för batch-import av DocumentCandidate.
-- Ny, minimal run-modell analog med BRF-052 (currentStep/totalSteps/
-- stepName/stepHistory) - medvetet ingen items-tabell, se schema.prisma.

CREATE TYPE "DocumentImportBatchStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

CREATE TABLE "document_import_batch_run" (
    "id" TEXT NOT NULL,
    "status" "DocumentImportBatchStatus" NOT NULL DEFAULT 'PENDING',
    "candidate_ids" JSONB NOT NULL,
    "current_step" INTEGER,
    "total_steps" INTEGER,
    "step_name" TEXT,
    "step_history" JSONB,
    "total_items" INTEGER NOT NULL DEFAULT 0,
    "processed_items" INTEGER NOT NULL DEFAULT 0,
    "failed_items" INTEGER NOT NULL DEFAULT 0,
    "current_item_label" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "error_message" TEXT,

    CONSTRAINT "document_import_batch_run_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "document_import_batch_run_status_idx" ON "document_import_batch_run"("status");
