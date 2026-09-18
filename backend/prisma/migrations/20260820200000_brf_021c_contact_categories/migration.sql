-- CreateEnum
CREATE TYPE "BrfContactCategory" AS ENUM ('BRF_GENERAL', 'BOARD_ROLE', 'MANAGING_AGENT');

-- CreateEnum
CREATE TYPE "ManagingAgentContactType" AS ENUM ('ECONOMIC', 'TECHNICAL', 'ADMINISTRATIVE', 'PROPERTY_CARETAKER', 'OTHER');

-- AlterTable
ALTER TABLE "brf_contact" ADD COLUMN     "agent_type" "ManagingAgentContactType",
ADD COLUMN     "category" "BrfContactCategory" NOT NULL DEFAULT 'BRF_GENERAL',
ADD COLUMN     "contact_person_name" TEXT,
ADD COLUMN     "label" TEXT,
ADD COLUMN     "managing_agent_id" TEXT,
ADD COLUMN     "role" "BoardRole";

-- CreateIndex
CREATE INDEX "brf_contact_brf_id_category_idx" ON "brf_contact"("brf_id", "category");

-- CreateIndex
CREATE INDEX "brf_contact_managing_agent_id_idx" ON "brf_contact"("managing_agent_id");

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_managing_agent_id_fkey" FOREIGN KEY ("managing_agent_id") REFERENCES "managing_agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
