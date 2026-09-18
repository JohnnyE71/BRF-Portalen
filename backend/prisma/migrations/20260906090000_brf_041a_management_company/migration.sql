-- BRF-041A: forvaltare (ekonomisk/teknisk) fran arsredovisningar.
ALTER TYPE "FindingType" ADD VALUE 'MANAGEMENT_COMPANY_MENTION';

ALTER TABLE "extracted_finding" ADD COLUMN "identified_managing_agent_id" TEXT;
ALTER TABLE "extracted_finding" ADD COLUMN "management_company_name" TEXT;

CREATE INDEX "extracted_finding_identified_managing_agent_id_idx" ON "extracted_finding"("identified_managing_agent_id");
CREATE INDEX "extracted_finding_management_company_name_idx" ON "extracted_finding"("management_company_name");

ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_identified_managing_agent_id_fkey" FOREIGN KEY ("identified_managing_agent_id") REFERENCES "managing_agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
