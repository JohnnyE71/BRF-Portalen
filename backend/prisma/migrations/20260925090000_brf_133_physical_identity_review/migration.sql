-- BRF-133: Physical Identity Review Queue (blockerade reverification-fynd
-- från BRF-131/132: STRUCTURAL_CHANGE/IDENTITY_CONFLICT).
-- Genererad via `prisma migrate diff` mot LIVE-databasen (samma tekniska
-- procedur som BRF-129/BRF-130 - shadow-DB-replay av äldre migrationer
-- misslyckas i denna miljö, se docs/ARCHITECTURE.md "Migrationer"). En
-- orelaterad rad (`ALTER TABLE document_text ALTER COLUMN search_vector
-- DROP DEFAULT`), som bara speglar en förbefintlig, orelaterad drift mellan
-- databasen och schema.prisma, är MEDVETET UTELÄMNAD här - ingen unrelated
-- cleanup (samma princip som BRF-129s migration.sql).

-- CreateEnum
CREATE TYPE "PhysicalIdentityReviewVerificationMode" AS ENUM ('ADDRESS_BASED', 'REGISTER_UNIT_BASED');

-- CreateEnum
CREATE TYPE "PhysicalIdentityReviewClassification" AS ENUM ('STRUCTURAL_CHANGE', 'IDENTITY_CONFLICT');

-- CreateEnum
CREATE TYPE "PhysicalIdentityReviewStatus" AS ENUM ('OPEN', 'APPROVED', 'REJECTED', 'STALE', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "PhysicalIdentityReviewDecisionType" AS ENUM ('APPROVE_PROPOSED', 'KEEP_CURRENT', 'DEFER');

-- CreateTable
CREATE TABLE "physical_identity_review_item" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "verification_mode" "PhysicalIdentityReviewVerificationMode" NOT NULL,
    "classification" "PhysicalIdentityReviewClassification" NOT NULL,
    "status" "PhysicalIdentityReviewStatus" NOT NULL DEFAULT 'OPEN',
    "current_snapshot" JSONB NOT NULL,
    "proposed_snapshot" JSONB NOT NULL,
    "current_fingerprint" TEXT NOT NULL,
    "proposed_fingerprint" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source_run_label" TEXT,
    "review_version" TEXT NOT NULL,
    "decision" "PhysicalIdentityReviewDecisionType",
    "decision_note" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" TEXT,
    "defer_notes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "superseded_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "physical_identity_review_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "physical_identity_review_audit_event" (
    "id" TEXT NOT NULL,
    "review_item_id" TEXT NOT NULL,
    "decision" "PhysicalIdentityReviewDecisionType" NOT NULL,
    "review_version_at_event" TEXT NOT NULL,
    "current_fingerprint_at_event" TEXT NOT NULL,
    "proposed_fingerprint_at_event" TEXT NOT NULL,
    "apply_result" TEXT NOT NULL,
    "note" TEXT,
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "physical_identity_review_audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "physical_identity_review_item_superseded_by_id_key" ON "physical_identity_review_item"("superseded_by_id");

-- CreateIndex
CREATE INDEX "physical_identity_review_item_brf_id_verification_mode_stat_idx" ON "physical_identity_review_item"("brf_id", "verification_mode", "status");

-- CreateIndex
CREATE INDEX "physical_identity_review_item_status_classification_idx" ON "physical_identity_review_item"("status", "classification");

-- CreateIndex
CREATE INDEX "physical_identity_review_item_created_at_idx" ON "physical_identity_review_item"("created_at");

-- CreateIndex
CREATE INDEX "physical_identity_review_audit_event_review_item_id_idx" ON "physical_identity_review_audit_event"("review_item_id");

-- CreateIndex
CREATE INDEX "physical_identity_review_audit_event_created_at_idx" ON "physical_identity_review_audit_event"("created_at");

-- AddForeignKey
ALTER TABLE "physical_identity_review_item" ADD CONSTRAINT "physical_identity_review_item_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_identity_review_item" ADD CONSTRAINT "physical_identity_review_item_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_identity_review_item" ADD CONSTRAINT "physical_identity_review_item_superseded_by_id_fkey" FOREIGN KEY ("superseded_by_id") REFERENCES "physical_identity_review_item"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_identity_review_audit_event" ADD CONSTRAINT "physical_identity_review_audit_event_review_item_id_fkey" FOREIGN KEY ("review_item_id") REFERENCES "physical_identity_review_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physical_identity_review_audit_event" ADD CONSTRAINT "physical_identity_review_audit_event_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
