-- BRF-040: kontrollerad Extraction -> Review -> Apply.
-- Nytt BrfFieldName-varde for det enda apply-eligible malfaltet denna sprint
-- (PROPERTY_FACTS_MENTION.apartmentCountTotal -> Brf.apartmentCount).
ALTER TYPE "BrfFieldName" ADD VALUE 'APARTMENT_COUNT';

-- Denormaliserad "senaste apply"-bekvamlighet pa ExtractedFinding (samma
-- monster som BRF-039:s corrected_fields/review_comment).
ALTER TABLE "extracted_finding" ADD COLUMN "applied_at" TIMESTAMP(3);
ALTER TABLE "extracted_finding" ADD COLUMN "applied_target_field" TEXT;

-- Append-only audit-logg for sjalva apply-handelsen (en rad per
-- (finding_id, target_field)-par). Vardet som skrevs till Brf provenensas
-- via den befintliga brf_field_evidence-tabellen (brf_field_evidence_id).
CREATE TABLE "extracted_finding_apply" (
    "id" TEXT NOT NULL,
    "finding_id" TEXT NOT NULL,
    "target_field" TEXT NOT NULL,
    "target_model" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "previous_value" TEXT,
    "new_value" TEXT NOT NULL,
    "brf_field_evidence_id" TEXT NOT NULL,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "applied_by_id" TEXT,

    CONSTRAINT "extracted_finding_apply_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "extracted_finding_apply_brf_field_evidence_id_key" ON "extracted_finding_apply"("brf_field_evidence_id");
CREATE UNIQUE INDEX "extracted_finding_apply_finding_id_target_field_key" ON "extracted_finding_apply"("finding_id", "target_field");
CREATE INDEX "extracted_finding_apply_brf_id_target_field_idx" ON "extracted_finding_apply"("brf_id", "target_field");
CREATE INDEX "extracted_finding_apply_applied_by_id_idx" ON "extracted_finding_apply"("applied_by_id");

ALTER TABLE "extracted_finding_apply" ADD CONSTRAINT "extracted_finding_apply_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "extracted_finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "extracted_finding_apply" ADD CONSTRAINT "extracted_finding_apply_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "extracted_finding_apply" ADD CONSTRAINT "extracted_finding_apply_brf_field_evidence_id_fkey" FOREIGN KEY ("brf_field_evidence_id") REFERENCES "brf_field_evidence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "extracted_finding_apply" ADD CONSTRAINT "extracted_finding_apply_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
