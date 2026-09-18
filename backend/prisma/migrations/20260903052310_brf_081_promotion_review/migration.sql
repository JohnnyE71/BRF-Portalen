-- CreateEnum
CREATE TYPE "PromotionReviewDecision" AS ENUM ('APPROVE_FOR_PROMOTION', 'REJECT', 'KEEP_REVIEW');

-- AlterTable
ALTER TABLE "brf_candidate" ADD COLUMN     "promotion_review_decision" "PromotionReviewDecision",
ADD COLUMN     "promotion_review_reason" TEXT,
ADD COLUMN     "promotion_reviewed_at" TIMESTAMP(3),
ADD COLUMN     "promotion_reviewed_by_id" TEXT;

-- AddForeignKey
ALTER TABLE "brf_candidate" ADD CONSTRAINT "brf_candidate_promotion_reviewed_by_id_fkey" FOREIGN KEY ("promotion_reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
