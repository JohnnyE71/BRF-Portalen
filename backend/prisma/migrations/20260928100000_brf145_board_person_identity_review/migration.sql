-- BRF-145 (Board Person Identity Review & Safe Resolution) — namnkollision
-- med den TIDIGARE, orelaterade BRF-145 (Address Source Conflict Review,
-- 2026-09-15). Se prisma/schema.prisma-kommentaren för fullständig
-- motivering. Rent additivt — inga befintliga tabeller/kolumner ändras.
--
-- NOTE: migrationen skapades manuellt via `prisma migrate diff
-- --from-config-datasource --to-schema` (den vanliga `prisma migrate dev`
-- misslyckas mot shadow-databasen p.g.a. ett förbefintligt, orelaterat
-- problem i migrationen 20260908090000_brf_059_enrichment_run, som medvetet
-- utelämnar sitt CreateEnum-statement — se den migrationens egen kommentar.
-- Två orelaterade drift-statements från diff-verktyget (en
-- "document_text"."search_vector"-DROP DEFAULT och en RenameIndex för
-- building_image_candidate) uteslöts avsiktligt härifrån - de är
-- förbefintlig, orelaterad drift och hör inte till denna sprint.

-- CreateEnum
CREATE TYPE "BoardPersonIdentityReviewStatus" AS ENUM ('OPEN', 'PENDING_APPLY', 'RESOLVED', 'STALE', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "BoardPersonIdentityReviewDecisionType" AS ENUM ('SAME_PERSON', 'DIFFERENT_PERSONS', 'KEEP_SEPARATE_UNRESOLVED', 'REJECT_REVIEW');

-- CreateEnum
CREATE TYPE "BoardPersonIdentityRoleConflictCategory" AS ENUM ('COMPATIBLE_ROLE_COMBINATION', 'POSSIBLE_DUPLICATE_EXTRACTION', 'TRUE_ROLE_CONFLICT', 'INSUFFICIENT_EVIDENCE');

-- CreateTable
CREATE TABLE "board_person_identity_review" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "candidate_person_key" TEXT NOT NULL,
    "board_member_ids" JSONB NOT NULL,
    "evidence_snapshot" JSONB NOT NULL,
    "blockers" JSONB NOT NULL,
    "role_conflict_category" "BoardPersonIdentityRoleConflictCategory" NOT NULL,
    "reason" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "review_version" TEXT NOT NULL,
    "status" "BoardPersonIdentityReviewStatus" NOT NULL DEFAULT 'OPEN',
    "decision" "BoardPersonIdentityReviewDecisionType",
    "decision_note" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" TEXT,
    "applied_at" TIMESTAMP(3),
    "applied_by_id" TEXT,
    "superseded_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "board_person_identity_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_person_identity_review_audit_event" (
    "id" TEXT NOT NULL,
    "review_item_id" TEXT NOT NULL,
    "decision" "BoardPersonIdentityReviewDecisionType",
    "review_version_at_event" TEXT NOT NULL,
    "fingerprint_at_event" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_person_identity_review_audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "board_person_identity_review_superseded_by_id_key" ON "board_person_identity_review"("superseded_by_id");

-- CreateIndex
CREATE INDEX "board_person_identity_review_brf_id_candidate_person_key_idx" ON "board_person_identity_review"("brf_id", "candidate_person_key");

-- CreateIndex
CREATE INDEX "board_person_identity_review_status_idx" ON "board_person_identity_review"("status");

-- CreateIndex
CREATE INDEX "board_person_identity_review_decided_at_idx" ON "board_person_identity_review"("decided_at");

-- CreateIndex
CREATE INDEX "board_person_identity_review_audit_event_review_item_id_idx" ON "board_person_identity_review_audit_event"("review_item_id");

-- AddForeignKey
ALTER TABLE "board_person_identity_review" ADD CONSTRAINT "board_person_identity_review_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_person_identity_review" ADD CONSTRAINT "board_person_identity_review_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_person_identity_review" ADD CONSTRAINT "board_person_identity_review_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_person_identity_review" ADD CONSTRAINT "board_person_identity_review_superseded_by_id_fkey" FOREIGN KEY ("superseded_by_id") REFERENCES "board_person_identity_review"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_person_identity_review_audit_event" ADD CONSTRAINT "board_person_identity_review_audit_event_review_item_id_fkey" FOREIGN KEY ("review_item_id") REFERENCES "board_person_identity_review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_person_identity_review_audit_event" ADD CONSTRAINT "board_person_identity_review_audit_event_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
