-- BRF-005B: fältnivåmedveten granskningskö. Ren omdöpning/förfining av
-- BolagsverketCheckOutcome (INGEN betydelseändring för befintliga rader -
-- se schema.prisma-kommentaren): NO_DIFFERENCE+HAS_LOCAL_ONLY_ONLY slås ihop
-- till NO_DIFFERENCES, HAS_REMOTE_ONLY->REMOTE_ONLY_ONLY, CHECK_FAILED->
-- CHECK_ERROR, HAS_DIFFERENT/IDENTITY_CONFLICT oförändrade namn. Säker: alla
-- befintliga rader har outcome='HAS_DIFFERENT', vars namn INTE ändras.

-- AlterEnum
BEGIN;
CREATE TYPE "BolagsverketCheckOutcome_new" AS ENUM ('NO_DIFFERENCES', 'REMOTE_ONLY_ONLY', 'HAS_DIFFERENT', 'IDENTITY_CONFLICT', 'CHECK_ERROR');
ALTER TABLE "bolagsverket_check_result" ALTER COLUMN "outcome" TYPE "BolagsverketCheckOutcome_new" USING ("outcome"::text::"BolagsverketCheckOutcome_new");
ALTER TYPE "BolagsverketCheckOutcome" RENAME TO "BolagsverketCheckOutcome_old";
ALTER TYPE "BolagsverketCheckOutcome_new" RENAME TO "BolagsverketCheckOutcome";
DROP TYPE "public"."BolagsverketCheckOutcome_old";
COMMIT;

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- AlterTable: BolagsverketBulkCheckRun-räknarna ersätts av de fem nya
-- fältnivåmedvetna kategorierna (se schema.prisma). Endast provisoriska
-- körningssammanfattningar tappas (inte BRF-data) - se CLAUDE.md §6.
ALTER TABLE "bolagsverket_bulk_check_run" DROP COLUMN "failed_count",
DROP COLUMN "needs_review_count",
DROP COLUMN "no_difference_count",
DROP COLUMN "succeeded_count",
ADD COLUMN     "check_error_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "has_different_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "identity_conflict_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "no_differences_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "remote_only_only_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: BolagsverketCheckResult får fältnivåräknare. Befintliga rader
-- (kontrollerade FÖRE denna sprint) får 0 här tills de kontrolleras på nytt
-- - se schema.prisma-kommentaren.
ALTER TABLE "bolagsverket_check_result" ADD COLUMN     "both_empty_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "different_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "local_only_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "remote_only_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "same_count" INTEGER NOT NULL DEFAULT 0;
