-- BRF-069: website review & apply. Samma appliedAt/appliedById-mönster som
-- BoardMember/BrfContact (BRF-049) - en granskning ("kandidaten är korrekt
-- bedömd") är INTE detsamma som en apply ("denna URL är nu skriven till
-- Brf.website"). Ingen ny status-enum-post - status förblir
-- APPROVED/REJECTED.

-- AlterTable
ALTER TABLE "external_source_candidate" ADD COLUMN "applied_at" TIMESTAMP(3),
ADD COLUMN "applied_by_id" TEXT;

-- CreateIndex
CREATE INDEX "external_source_candidate_applied_by_id_idx" ON "external_source_candidate"("applied_by_id");

-- AddForeignKey
ALTER TABLE "external_source_candidate" ADD CONSTRAINT "external_source_candidate_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
