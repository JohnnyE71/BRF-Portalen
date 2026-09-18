-- BRF-025A: minsta additiva komplettering av den redan befintliga
-- Agreement/AgreementService/PriceRecord/Supplier-modellen (bedömd GO i
-- BRF-024C) för TV & Bredband-sektionen. Inga nya tabeller - endast fem
-- nya, valfria kolumner på agreement_service (tri-state-fält enligt samma
-- mönster som redan etablerat för group_agreement, samt två nya, explicit
-- namngivna leverantörsroller mot det redan befintliga supplier-registret)
-- och fem nya AgreementServiceFieldName-enumvärden för evidensspårning
-- (återanvänder befintliga value_bool/value_supplier_id-kolumner på
-- agreement_service_field_evidence - inga nya evidenskolumner).

-- AlterEnum
ALTER TYPE "AgreementServiceFieldName" ADD VALUE 'INCLUDED_IN_FEE';
ALTER TYPE "AgreementServiceFieldName" ADD VALUE 'FIBER_TO_PROPERTY';
ALTER TYPE "AgreementServiceFieldName" ADD VALUE 'OPEN_NETWORK';
ALTER TYPE "AgreementServiceFieldName" ADD VALUE 'NETWORK_OWNER_ID';
ALTER TYPE "AgreementServiceFieldName" ADD VALUE 'COMMUNICATIONS_OPERATOR_ID';

-- AlterTable
ALTER TABLE "agreement_service" ADD COLUMN     "communications_operator_id" TEXT,
ADD COLUMN     "fiber_to_property" BOOLEAN,
ADD COLUMN     "included_in_fee" BOOLEAN,
ADD COLUMN     "network_owner_id" TEXT,
ADD COLUMN     "open_network" BOOLEAN;

-- CreateIndex
CREATE INDEX "agreement_service_network_owner_id_idx" ON "agreement_service"("network_owner_id");

-- CreateIndex
CREATE INDEX "agreement_service_communications_operator_id_idx" ON "agreement_service"("communications_operator_id");

-- AddForeignKey
ALTER TABLE "agreement_service" ADD CONSTRAINT "agreement_service_network_owner_id_fkey" FOREIGN KEY ("network_owner_id") REFERENCES "supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service" ADD CONSTRAINT "agreement_service_communications_operator_id_fkey" FOREIGN KEY ("communications_operator_id") REFERENCES "supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;
