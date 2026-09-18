-- BRF-113: dokumentinkorgen. ENBART additivt: nya enumvärden, nullable
-- kolumner med defaults och index. Ingen rad ändras, inget raderas.

-- DiscoveryMethod += BROKER
ALTER TYPE "DiscoveryMethod" ADD VALUE 'BROKER';

-- Hämtningsstatus (skild från om referensen hittades)
CREATE TYPE "DocumentFetchStatus" AS ENUM ('UNKNOWN', 'ALLOWED', 'BLOCKED_BY_ROBOTS', 'LINK_UNAVAILABLE', 'FETCH_FAILED');

-- Granskningsutfall (kompletterar status=REJECTED)
CREATE TYPE "DocumentCandidateReviewOutcome" AS ENUM ('WRONG_DOCUMENT', 'WRONG_BRF', 'WRONG_YEAR', 'CONFLICT', 'LINK_UNAVAILABLE', 'ALREADY_EXISTS', 'OTHER');

ALTER TABLE "document_candidate"
  ADD COLUMN "fetch_status" "DocumentFetchStatus" NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN "fetch_status_checked_at" TIMESTAMP(3),
  ADD COLUMN "last_seen_at" TIMESTAMP(3),
  ADD COLUMN "provider" TEXT,
  ADD COLUMN "fiscal_year_basis" TEXT,
  ADD COLUMN "review_outcome" "DocumentCandidateReviewOutcome",
  ADD COLUMN "review_note" TEXT;

CREATE INDEX "document_candidate_status_suggested_fiscal_year_idx" ON "document_candidate"("status", "suggested_fiscal_year");
CREATE INDEX "document_candidate_fetch_status_idx" ON "document_candidate"("fetch_status");
