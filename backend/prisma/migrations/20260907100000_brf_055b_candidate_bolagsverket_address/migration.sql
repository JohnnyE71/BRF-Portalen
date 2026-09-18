-- BRF-055B DEL 7: additiv persistering av Bolagsverkets registrerade
-- korrespondensadress på BrfCandidate, sparad vid samma verifieringstillfälle
-- som de befintliga bolagsverket_*-fälten. Nullable, ingen backfill av
-- befintliga rader i denna migration (görs separat, deterministiskt, från
-- redan hämtad data - se BRF-055B DEL 8).
ALTER TABLE "brf_candidate"
  ADD COLUMN "bolagsverket_street" TEXT,
  ADD COLUMN "bolagsverket_postal_code" TEXT,
  ADD COLUMN "bolagsverket_postal_city" TEXT,
  ADD COLUMN "bolagsverket_care_of" TEXT;
