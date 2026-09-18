-- CreateEnum
CREATE TYPE "BrfWorkItemResultOutcome" AS ENUM ('SUCCESS', 'NO_LONGER_APPLICABLE');

-- AlterTable
ALTER TABLE "brf_work_item" ADD COLUMN     "result_data" JSONB,
ADD COLUMN     "result_outcome" "BrfWorkItemResultOutcome",
ADD COLUMN     "result_summary" TEXT;
