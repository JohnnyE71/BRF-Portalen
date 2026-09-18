-- BRF-142: additiv utökning av board_member - stabil personidentitet inom
-- BRF:en (person_key) samt egen provenance för en manuellt registrerad
-- kontaktuppgift (contact_*), oberoende av radens vanliga
-- source_reference_id/document_id. Ingen befintlig kolumn ändras/raderas,
-- inga defaultvärden gissas för befintliga rader.

-- CreateEnum
CREATE TYPE "ContactAcquisitionMethod" AS ENUM ('AUTOMATIC_PUBLIC_ROLE_SOURCE', 'MANUAL_EXTERNAL_LOOKUP', 'MANUAL_ENTRY');

-- AlterTable
ALTER TABLE "board_member" ADD COLUMN     "person_key" TEXT,
ADD COLUMN     "contact_method" "ContactAcquisitionMethod",
ADD COLUMN     "contact_source_label" TEXT,
ADD COLUMN     "contact_source_url" TEXT,
ADD COLUMN     "contact_comment" TEXT,
ADD COLUMN     "contact_registered_at" TIMESTAMP(3),
ADD COLUMN     "contact_registered_by_id" TEXT;

-- CreateIndex
CREATE INDEX "board_member_brf_id_person_key_idx" ON "board_member"("brf_id", "person_key");

-- CreateIndex
CREATE INDEX "board_member_contact_registered_by_id_idx" ON "board_member"("contact_registered_by_id");

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_contact_registered_by_id_fkey" FOREIGN KEY ("contact_registered_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
