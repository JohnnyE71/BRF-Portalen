-- BRF-052: SCB-först discovery med SvenskBrf som kompletterande källa,
-- samt en minimal, additiv jobbstatusmodell (steg/progress) för längre
-- körningar. Samtliga tillägg är nullable/utan default för befintliga
-- rader - ingen bakåtkompatibilitetsrisk.

-- AlterEnum: en ny körnings-etikett för den sammanslagna SCB+SvenskBrf-
-- ordningen (se BrfPopulationSource-kommentaren i schema.prisma).
ALTER TYPE "BrfPopulationSource" ADD VALUE 'SCB_AND_SVENSKBRF';

-- AlterTable: enkel, namngiven jobbstatus (aldrig en gissad procentandel av
-- "hela jobbet") + en enkel, JSON-baserad steghistorik.
ALTER TABLE "brf_population_discovery_run"
  ADD COLUMN "current_step" INTEGER,
  ADD COLUMN "total_steps" INTEGER,
  ADD COLUMN "step_name" TEXT,
  ADD COLUMN "step_history" JSONB;

-- AlterTable: multi-källe-proveniens för BrfCandidate - se den utökade
-- kodkommentaren i schema.prisma för varför detta (två nullable
-- tidsstämplar) är minsta nödvändiga tillägg istället för en ny
-- SourceRole-modell eller en ny observationstabell.
ALTER TABLE "brf_candidate"
  ADD COLUMN "scb_observed_at" TIMESTAMP(3),
  ADD COLUMN "svenskbrf_observed_at" TIMESTAMP(3);
