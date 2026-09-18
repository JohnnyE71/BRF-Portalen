-- BRF-049: apply-grind för styrelse-/kontaktuppgifter.
-- RecencyLevel persisteras nu vid observationstillfället (från samma sidtext
-- fyndet kom ifrån) istället för att beräknas om vid en senare, separat
-- ombhämtning (se schema.prisma:s RecencyLevel-kommentar). appliedAt/
-- appliedById markerar att en människa bekräftat raden som AKTUELL,
-- bekräftad masterdata - skilt från reviewedAt/reviewedById (som bara
-- betyder "uppgiften stämmer", inte "detta är styrelsen just nu").

-- CreateEnum
CREATE TYPE "RecencyLevel" AS ENUM ('CURRENT_STRONG', 'CURRENT_PLAUSIBLE', 'UNKNOWN', 'OUTDATED');

-- AlterTable
ALTER TABLE "board_member" ADD COLUMN "recency_level" "RecencyLevel",
ADD COLUMN "applied_at" TIMESTAMP(3),
ADD COLUMN "applied_by_id" TEXT;

-- AlterTable
ALTER TABLE "brf_contact" ADD COLUMN "recency_level" "RecencyLevel",
ADD COLUMN "applied_at" TIMESTAMP(3),
ADD COLUMN "applied_by_id" TEXT;

-- CreateIndex
CREATE INDEX "board_member_applied_by_id_idx" ON "board_member"("applied_by_id");

-- CreateIndex
CREATE INDEX "brf_contact_applied_by_id_idx" ON "brf_contact"("applied_by_id");

-- AddForeignKey
ALTER TABLE "board_member" ADD CONSTRAINT "board_member_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_contact" ADD CONSTRAINT "brf_contact_applied_by_id_fkey" FOREIGN KEY ("applied_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
