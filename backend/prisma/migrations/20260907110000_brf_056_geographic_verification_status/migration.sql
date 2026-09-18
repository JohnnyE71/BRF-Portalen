-- BRF-056 DEL 1: strukturerad, mänskligt/verifierat geografiskt beslut för
-- SvenskBRF-only-kandidater. Nullable, additiv - ingen backfill i denna
-- migration (görs deterministiskt från BRF-055B:s redan producerade
-- underlag, se BRF-056 DEL 2).
CREATE TYPE "GeographicVerificationStatus" AS ENUM (
  'CONFIRMED_TARGET_MUNICIPALITY',
  'CONFIRMED_OTHER_MUNICIPALITY',
  'INSUFFICIENT_EVIDENCE',
  'SOURCE_DATA_ERROR'
);

ALTER TABLE "brf_candidate"
  ADD COLUMN "geographic_verification_status" "GeographicVerificationStatus",
  ADD COLUMN "geographic_verified_at" TIMESTAMP(3),
  ADD COLUMN "geographic_verification_note" TEXT;
