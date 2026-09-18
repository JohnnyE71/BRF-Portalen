-- BRF-039 DEL 2: additiv utökning av den redan befintliga
-- VerificationStatus-mekanismen på ExtractedFinding (verificationStatus/
-- verifiedById/verifiedAt fanns redan sedan tidigare) - PENDING/APPROVED/
-- REJECTED mappas till de befintliga UNVERIFIED/VERIFIED/REJECTED-värdena,
-- endast CORRECTED är nytt.
ALTER TYPE "VerificationStatus" ADD VALUE 'CORRECTED';

-- BRF-039 DEL 2/4: correctedFields bevarar människans korrigerade värde
-- UTAN att någonsin skriva över proposedFields (det ursprungliga,
-- maskinellt extraherade värdet). reviewComment är en denormaliserad
-- bekvämlighetskopia av den SENASTE kommentaren - fullständig historik
-- finns i extracted_finding_review.
ALTER TABLE "extracted_finding" ADD COLUMN "corrected_fields" JSONB;
ALTER TABLE "extracted_finding" ADD COLUMN "review_comment" TEXT;

-- BRF-039 DEL 12: append-only granskningshistorik - samma lättviktiga
-- Evidence-tabellmönster som brf_candidate_evidence/
-- document_candidate_evidence/external_source_candidate_evidence.
CREATE TABLE "extracted_finding_review" (
    "id" TEXT NOT NULL,
    "finding_id" TEXT NOT NULL,
    "status_before" "VerificationStatus" NOT NULL,
    "status_after" "VerificationStatus" NOT NULL,
    "corrected_fields" JSONB,
    "comment" TEXT,
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extracted_finding_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "extracted_finding_review_finding_id_idx" ON "extracted_finding_review"("finding_id");

-- CreateIndex
CREATE INDEX "extracted_finding_review_reviewed_by_id_idx" ON "extracted_finding_review"("reviewed_by_id");

-- AddForeignKey
ALTER TABLE "extracted_finding_review" ADD CONSTRAINT "extracted_finding_review_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "extracted_finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding_review" ADD CONSTRAINT "extracted_finding_review_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
