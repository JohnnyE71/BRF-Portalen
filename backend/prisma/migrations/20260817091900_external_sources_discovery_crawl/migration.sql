-- CreateEnum
CREATE TYPE "ExternalSourceKind" AS ENUM ('BRF_WEBSITE', 'MANAGER_PAGE', 'BROKER_SITE', 'OTHER');

-- CreateEnum
CREATE TYPE "ExternalSourceCandidateStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CRAWLED', 'CRAWL_FAILED');

-- CreateEnum
CREATE TYPE "ExternalSourceFieldName" AS ENUM ('EMAIL', 'PHONE', 'MANAGING_AGENT', 'APARTMENT_COUNT', 'BUILD_YEAR', 'RENOVATION_INFO', 'BROADBAND_PROVIDER', 'BROADBAND_SPEED', 'TV_PROVIDER', 'TV_PACKAGE', 'BROADBAND_COST', 'TV_COST', 'PARKING', 'ENERGY_INFO', 'ANNUAL_REPORT_LINK', 'BYLAWS_LINK');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "IdentityEvidenceType" ADD VALUE 'ADDRESS_MATCH_ON_PAGE';
ALTER TYPE "IdentityEvidenceType" ADD VALUE 'NAME_AND_MUNICIPALITY_MATCH_ON_PAGE';

-- Not applying: Prisma's diff engine sees document_text.search_vector
-- (hand-written GENERATED tsvector column) and the pg_trgm indexes as
-- drift because they're not representable in schema.prisma (see comment at
-- top of schema.prisma). Known false positive - same as every prior
-- migration in this project. DROPPING these would destroy full-text/trigram
-- search, so those lines are intentionally removed here, not applied.

-- CreateTable
CREATE TABLE "external_source_candidate" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "kind" "ExternalSourceKind" NOT NULL,
    "title" TEXT,
    "discovered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discovery_method" "DiscoveryMethod" NOT NULL,
    "status" "ExternalSourceCandidateStatus" NOT NULL DEFAULT 'PENDING',
    "identity_confidence" "IdentityConfidence" NOT NULL DEFAULT 'LOW',
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_id" TEXT,
    "last_crawled_at" TIMESTAMP(3),
    "crawl_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "external_source_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_source_candidate_evidence" (
    "id" TEXT NOT NULL,
    "candidate_id" TEXT NOT NULL,
    "type" "IdentityEvidenceType" NOT NULL,
    "detail" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_source_candidate_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_source_discovery_run" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "status" "DiscoveryRunStatus" NOT NULL DEFAULT 'RUNNING',
    "candidates_found" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "external_source_discovery_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_source_finding" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "candidate_id" TEXT NOT NULL,
    "field_name" "ExternalSourceFieldName" NOT NULL,
    "raw_value" TEXT NOT NULL,
    "data_quality" "DataQuality" NOT NULL,
    "source_reference_id" TEXT NOT NULL,
    "verification_status" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_source_finding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "external_source_candidate_brf_id_idx" ON "external_source_candidate"("brf_id");

-- CreateIndex
CREATE INDEX "external_source_candidate_status_idx" ON "external_source_candidate"("status");

-- CreateIndex
CREATE UNIQUE INDEX "external_source_candidate_brf_id_url_key" ON "external_source_candidate"("brf_id", "url");

-- CreateIndex
CREATE INDEX "external_source_candidate_evidence_candidate_id_idx" ON "external_source_candidate_evidence"("candidate_id");

-- CreateIndex
CREATE INDEX "external_source_discovery_run_brf_id_idx" ON "external_source_discovery_run"("brf_id");

-- CreateIndex
CREATE INDEX "external_source_finding_brf_id_field_name_idx" ON "external_source_finding"("brf_id", "field_name");

-- CreateIndex
CREATE INDEX "external_source_finding_candidate_id_idx" ON "external_source_finding"("candidate_id");

-- CreateIndex
CREATE INDEX "external_source_finding_source_reference_id_idx" ON "external_source_finding"("source_reference_id");

-- AddForeignKey
ALTER TABLE "external_source_candidate" ADD CONSTRAINT "external_source_candidate_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_source_candidate" ADD CONSTRAINT "external_source_candidate_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_source_candidate_evidence" ADD CONSTRAINT "external_source_candidate_evidence_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "external_source_candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_source_discovery_run" ADD CONSTRAINT "external_source_discovery_run_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_source_finding" ADD CONSTRAINT "external_source_finding_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_source_finding" ADD CONSTRAINT "external_source_finding_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "external_source_candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_source_finding" ADD CONSTRAINT "external_source_finding_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
