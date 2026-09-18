-- CreateEnum
CREATE TYPE "AddressSourceConflictStatus" AS ENUM ('OPEN', 'RESOLVED', 'STALE', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "AddressSourceConflictDecisionType" AS ENUM ('USE_BRF_SOURCE_ADDRESS', 'USE_BOLAGSVERKET_ADDRESS', 'KEEP_UNRESOLVED');

-- CreateTable
CREATE TABLE "address_source_conflict_review" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "brf_source_address" JSONB NOT NULL,
    "bolagsverket_source_address" JSONB NOT NULL,
    "conflict_reason" TEXT NOT NULL,
    "status" "AddressSourceConflictStatus" NOT NULL DEFAULT 'OPEN',
    "fingerprint" TEXT NOT NULL,
    "review_version" TEXT NOT NULL,
    "decision" "AddressSourceConflictDecisionType",
    "decision_note" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" TEXT,
    "superseded_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "address_source_conflict_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "address_source_conflict_audit_event" (
    "id" TEXT NOT NULL,
    "review_item_id" TEXT NOT NULL,
    "decision" "AddressSourceConflictDecisionType",
    "review_version_at_event" TEXT NOT NULL,
    "fingerprint_at_event" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "decided_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "address_source_conflict_audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "address_source_conflict_review_superseded_by_id_key" ON "address_source_conflict_review"("superseded_by_id");

-- CreateIndex
CREATE INDEX "address_source_conflict_review_brf_id_status_idx" ON "address_source_conflict_review"("brf_id", "status");

-- CreateIndex
CREATE INDEX "address_source_conflict_review_status_idx" ON "address_source_conflict_review"("status");

-- CreateIndex
CREATE INDEX "address_source_conflict_audit_event_review_item_id_idx" ON "address_source_conflict_audit_event"("review_item_id");

-- AddForeignKey
ALTER TABLE "address_source_conflict_review" ADD CONSTRAINT "address_source_conflict_review_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "address_source_conflict_review" ADD CONSTRAINT "address_source_conflict_review_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "address_source_conflict_review" ADD CONSTRAINT "address_source_conflict_review_superseded_by_id_fkey" FOREIGN KEY ("superseded_by_id") REFERENCES "address_source_conflict_review"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "address_source_conflict_audit_event" ADD CONSTRAINT "address_source_conflict_audit_event_review_item_id_fkey" FOREIGN KEY ("review_item_id") REFERENCES "address_source_conflict_review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "address_source_conflict_audit_event" ADD CONSTRAINT "address_source_conflict_audit_event_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
