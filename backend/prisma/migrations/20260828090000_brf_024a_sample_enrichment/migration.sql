-- AlterTable
ALTER TABLE "brf_population_run_sample" ADD COLUMN     "city" TEXT,
ADD COLUMN     "municipality_at_source" TEXT,
ADD COLUMN     "municipality_code_at_source" TEXT,
ADD COLUMN     "postal_code" TEXT,
ADD COLUMN     "registration_date" TIMESTAMP(3),
ADD COLUMN     "source_status" TEXT;
