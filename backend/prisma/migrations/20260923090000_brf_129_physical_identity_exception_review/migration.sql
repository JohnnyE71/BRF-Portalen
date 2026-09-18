-- BRF-129: Physical Identity Exception Review
-- Genererad via `prisma migrate diff` mot LIVE-databasen (shadow-DB-replay av
-- den äldre migrationen 20260908090000_brf_059_enrichment_run misslyckas i
-- denna miljö, ett redan känt, orelaterat driftproblem - se
-- docs/ARCHITECTURE.md "Migrationer"). En orelaterad rad
-- (`ALTER TABLE document_text ALTER COLUMN search_vector DROP DEFAULT`),
-- som bara speglar en förbefintlig, orelaterad drift mellan databasen och
-- schema.prisma, är MEDVETET UTELÄMNAD här - ingen unrelated cleanup.

-- CreateEnum
CREATE TYPE "PhysicalIdentityExceptionReason" AS ENUM ('TYPO_VARIANT', 'OCR_VARIANT', 'MUNICIPALITY_MISMATCH', 'MULTIPLE_LANTMATERIET_MATCHES', 'NO_LANTMATERIET_MATCH', 'ALREADY_VERIFIED_VARIANT', 'SOURCE_CONFLICT', 'PROPERTY_COLLISION', 'INSUFFICIENT_EVIDENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "PhysicalIdentityFindingClassification" AS ENUM ('CANONICAL_EQUIVALENT', 'SOURCE_VARIANT', 'UNRESOLVED_REAL_PROPERTY', 'REJECTED_AS_FALSE_DESIGNATION');

-- CreateEnum
CREATE TYPE "PhysicalIdentityExceptionDecision" AS ENUM ('APPROVE_EXACT_MATCH', 'MARK_CANONICAL_EQUIVALENT', 'KEEP_UNRESOLVED', 'REJECT_FINDING', 'MARK_CONFLICT');

-- CreateTable
CREATE TABLE "physical_identity_exception_review" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "normalized_designation" TEXT NOT NULL,
    "source_lookup_id" TEXT,
    "reason" "PhysicalIdentityExceptionReason" NOT NULL,
    "classification" "PhysicalIdentityFindingClassification",
    "canonical_designation" TEXT,
    "decision" "PhysicalIdentityExceptionDecision" NOT NULL,
    "decision_note" TEXT NOT NULL,
    "review_version" TEXT NOT NULL,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "physical_identity_exception_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "physical_identity_exception_review_brf_id_normalized_design_idx" ON "physical_identity_exception_review"("brf_id", "normalized_designation");

-- CreateIndex
CREATE INDEX "physical_identity_exception_review_decided_at_idx" ON "physical_identity_exception_review"("decided_at");

-- AddForeignKey
ALTER TABLE "physical_identity_exception_review" ADD CONSTRAINT "physical_identity_exception_review_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_identity_exception_review" ADD CONSTRAINT "physical_identity_exception_review_source_lookup_id_fkey" FOREIGN KEY ("source_lookup_id") REFERENCES "property_designation_lookup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_identity_exception_review" ADD CONSTRAINT "physical_identity_exception_review_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
