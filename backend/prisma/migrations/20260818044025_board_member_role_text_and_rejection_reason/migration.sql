-- Not applying: Prisma's diff engine sees document_text.search_vector
-- (hand-written GENERATED tsvector column) and the pg_trgm indexes as drift
-- because they're not representable in schema.prisma (see comment at top of
-- schema.prisma). Known false positive - same as every prior migration in
-- this project. DROPPING these would destroy full-text/trigram search, so
-- those lines are intentionally removed here, not applied.

-- AlterTable
ALTER TABLE "board_member" ADD COLUMN     "rejection_reason" TEXT,
ADD COLUMN     "role_source_text" TEXT;

-- AlterTable
ALTER TABLE "brf_contact" ADD COLUMN     "rejection_reason" TEXT;
