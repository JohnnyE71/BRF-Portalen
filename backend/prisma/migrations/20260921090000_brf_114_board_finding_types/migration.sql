-- BRF-114: nya FindingType-värden för styrelseobservationer
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FindingType" ADD VALUE 'BOARD_MEMBER_MENTION';

ALTER TYPE "FindingType" ADD VALUE 'BOARD_EXCLUDED_PERSON_MENTION';
