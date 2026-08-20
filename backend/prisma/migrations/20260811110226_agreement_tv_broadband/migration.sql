-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AgreementFieldName" ADD VALUE 'AUTO_RENEW';
ALTER TYPE "AgreementFieldName" ADD VALUE 'RENEWAL_PERIOD_MONTHS';

-- AlterEnum
ALTER TYPE "AgreementServiceFieldName" ADD VALUE 'TV_BOX_COUNT';

-- AlterEnum
ALTER TYPE "AgreementStatus" ADD VALUE 'UNKNOWN';

-- AlterEnum
ALTER TYPE "ServiceType" ADD VALUE 'TELEPHONY';

-- AlterTable
ALTER TABLE "agreement" ADD COLUMN     "auto_renew" BOOLEAN,
ADD COLUMN     "comment" TEXT,
ADD COLUMN     "renewal_period_months" INTEGER;

-- AlterTable
ALTER TABLE "agreement_field_evidence" ADD COLUMN     "value_bool" BOOLEAN;

-- AlterTable
ALTER TABLE "agreement_service" ADD COLUMN     "tv_box_count" INTEGER;
