-- BRF-005D: fältspecifik granskningsklassificering på BolagsverketCheckResult
-- (namn/c-o/adress) - se schema.prisma för motiveringen.

-- OBS: Prisma diff-motorn föreslog här (som i tidigare sprintars migrationer)
-- att droppa document_text_search_vector_idx, supplier_name_trgm_idx och
-- supplier_alias_alias_trgm_idx samt att ta bort DEFAULT på search_vector-
-- kolumnen. Dessa hanteras inte av Prisma-schemat och ska INTE droppas.
-- Borttaget manuellt, se ARCHITECTURE.md.

-- AlterTable
ALTER TABLE "bolagsverket_check_result" ADD COLUMN     "address_different_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "care_of_different" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "name_different" BOOLEAN NOT NULL DEFAULT false;
