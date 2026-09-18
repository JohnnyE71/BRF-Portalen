
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FindingType" ADD VALUE 'BROADBAND_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'TV_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'COMBINED_TV_BROADBAND_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'SPEED_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'GROUP_AGREEMENT_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'INCLUDED_IN_FEE_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'COST_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'FIBER_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'NETWORK_OWNER_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'COMMUNICATIONS_OPERATOR_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'OPEN_NETWORK_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'CONTRACT_PERIOD_MENTION';

-- AlterTable
ALTER TABLE "extracted_finding" ADD COLUMN     "linked_agreement_service_id" TEXT,
ADD COLUMN     "proposed_fields" JSONB;

-- CreateIndex
CREATE INDEX "extracted_finding_linked_agreement_service_id_idx" ON "extracted_finding"("linked_agreement_service_id");

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_linked_agreement_service_id_fkey" FOREIGN KEY ("linked_agreement_service_id") REFERENCES "agreement_service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

