-- CreateEnum
CREATE TYPE "BrfWorkItemActionType" AS ENUM ('FIND_WEBSITE', 'FIND_ANNUAL_REPORT', 'RUN_OCR', 'EXTRACT_BOARD', 'REVIEW_BOARD', 'FIND_CONTACTS', 'REVIEW_CONTACTS', 'COMPLETE_BROADBAND', 'MANUAL_REVIEW');

-- CreateEnum
CREATE TYPE "BrfWorkItemStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BrfWorkItemPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH');

-- CreateTable
CREATE TABLE "brf_work_item" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "action_type" "BrfWorkItemActionType" NOT NULL,
    "status" "BrfWorkItemStatus" NOT NULL DEFAULT 'PENDING',
    "priority" "BrfWorkItemPriority" NOT NULL DEFAULT 'NORMAL',
    "reason" TEXT NOT NULL,
    "is_manual_override" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "error_message" TEXT,

    CONSTRAINT "brf_work_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "brf_work_item_brf_id_idx" ON "brf_work_item"("brf_id");

-- CreateIndex
CREATE INDEX "brf_work_item_brf_id_action_type_idx" ON "brf_work_item"("brf_id", "action_type");

-- CreateIndex
CREATE INDEX "brf_work_item_status_idx" ON "brf_work_item"("status");

-- CreateIndex
CREATE INDEX "brf_work_item_action_type_idx" ON "brf_work_item"("action_type");

-- AddForeignKey
ALTER TABLE "brf_work_item" ADD CONSTRAINT "brf_work_item_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_work_item" ADD CONSTRAINT "brf_work_item_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
