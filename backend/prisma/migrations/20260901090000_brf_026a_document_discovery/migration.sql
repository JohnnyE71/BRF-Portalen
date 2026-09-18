-- AlterEnum
ALTER TYPE "DocumentType" ADD VALUE 'MANAGEMENT_REPORT';

-- CreateTable
CREATE TABLE "document_discovery_settings" (
    "id" TEXT NOT NULL,
    "annual_report_enabled" BOOLEAN NOT NULL DEFAULT true,
    "management_report_enabled" BOOLEAN NOT NULL DEFAULT true,
    "priority_years" INTEGER[] DEFAULT ARRAY[2025, 2024, 2023, 2022]::INTEGER[],
    "primary_year" INTEGER NOT NULL DEFAULT 2025,
    "local_crawl_enabled" BOOLEAN NOT NULL DEFAULT true,
    "external_search_enabled" BOOLEAN NOT NULL DEFAULT true,
    "queries_per_brf" INTEGER NOT NULL DEFAULT 2,
    "early_stop_enabled" BOOLEAN NOT NULL DEFAULT true,
    "allow_unknown_year_to_review" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by_id" TEXT,

    CONSTRAINT "document_discovery_settings_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "document_discovery_settings" ADD CONSTRAINT "document_discovery_settings_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
