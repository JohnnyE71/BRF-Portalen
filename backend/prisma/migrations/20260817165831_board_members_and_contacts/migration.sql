-- CreateEnum
CREATE TYPE "BoardRole" AS ENUM ('ORDFORANDE', 'VICE_ORDFORANDE', 'KASSOR', 'SEKRETERARE', 'LEDAMOT', 'SUPPLEANT', 'REVISOR', 'VALBEREDNING', 'OVRIG');

-- AlterEnum
ALTER TYPE "VerificationStatus" ADD VALUE 'OUTDATED';

-- Not applying: Prisma's diff engine sees document_text.search_vector
-- (hand-written GENERATED tsvector column) and the pg_trgm indexes as drift
-- because they're not representable in schema.prisma (see comment at top of
-- schema.prisma). Known false positive - same as every prior migration in
-- this project. DROPPING these would destroy full-text/trigram search, so
-- those lines are intentionally removed here, not applied.

-- CreateTable
CREATE TABLE "board_member" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "BoardRole" NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "term_year" TEXT,
    "first_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "data_quality" "DataQuality" NOT NULL,
    "verification_status" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "source_reference_id" TEXT NOT NULL,
    "external_source_candidate_id" TEXT,
    "document_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "board_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brf_contact" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "contact_url" TEXT,
    "first_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "data_quality" "DataQuality" NOT NULL,
    "verification_status" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "source_reference_id" TEXT NOT NULL,
    "external_source_candidate_id" TEXT,
    "document_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_contact_search_run" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "status" "DiscoveryRunStatus" NOT NULL DEFAULT 'RUNNING',
    "board_members_found" INTEGER NOT NULL DEFAULT 0,
    "contacts_found" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "board_contact_search_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "board_member_brf_id_idx" ON "board_member"("brf_id");

-- CreateIndex
CREATE INDEX "board_member_brf_id_role_idx" ON "board_member"("brf_id", "role");

-- CreateIndex
CREATE INDEX "board_member_source_reference_id_idx" ON "board_member"("source_reference_id");

-- CreateIndex
CREATE INDEX "board_member_external_source_candidate_id_idx" ON "board_member"("external_source_candidate_id");

-- CreateIndex
CREATE INDEX "board_member_document_id_idx" ON "board_member"("document_id");

-- CreateIndex
CREATE INDEX "brf_contact_brf_id_idx" ON "brf_contact"("brf_id");

-- CreateIndex
CREATE INDEX "brf_contact_source_reference_id_idx" ON "brf_contact"("source_reference_id");

-- CreateIndex
CREATE INDEX "brf_contact_external_source_candidate_id_idx" ON "brf_contact"("external_source_candidate_id");

-- CreateIndex
CREATE INDEX "brf_contact_document_id_idx" ON "brf_contact"("document_id");

-- CreateIndex
CREATE INDEX "board_contact_search_run_brf_id_idx" ON "board_contact_search_run"("brf_id");

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_external_source_candidate_id_fkey" FOREIGN KEY ("external_source_candidate_id") REFERENCES "external_source_candidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_external_source_candidate_id_fkey" FOREIGN KEY ("external_source_candidate_id") REFERENCES "external_source_candidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_contact_search_run" ADD CONSTRAINT "board_contact_search_run_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;
