-- BRF-020C: generell modell för officiell tredjepartsstatistik (SCB
-- PxWebApi v2 idag, andra källor senare) lagrad som reproducerbara,
-- tidsstämplade snapshots. Rent additivt - ingen befintlig tabell/rad
-- påverkas.
-- CreateEnum
CREATE TYPE "OfficialStatisticGeographyType" AS ENUM ('MUNICIPALITY');

-- CreateEnum
CREATE TYPE "OfficialStatisticMetric" AS ENUM ('POPULATION', 'DWELLINGS_TOTAL', 'DWELLINGS_TENURE_BRF', 'DWELLINGS_BY_BUILDING_PERIOD');

-- CreateTable
CREATE TABLE "official_statistic_snapshot" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "source_table" TEXT NOT NULL,
    "metric" "OfficialStatisticMetric" NOT NULL,
    "geography_type" "OfficialStatisticGeographyType" NOT NULL DEFAULT 'MUNICIPALITY',
    "geography_code" TEXT NOT NULL,
    "geography_name" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "breakdown" TEXT NOT NULL DEFAULT '',
    "value" DECIMAL(18,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "dimensions" JSONB,
    "source_updated_at" TIMESTAMP(3),
    "fetched_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "official_statistic_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "official_statistic_snapshot_metric_geography_code_idx" ON "official_statistic_snapshot"("metric", "geography_code");

-- CreateIndex
CREATE INDEX "official_statistic_snapshot_geography_code_period_idx" ON "official_statistic_snapshot"("geography_code", "period");

-- CreateIndex
CREATE UNIQUE INDEX "official_statistic_snapshot_source_source_table_metric_geog_key" ON "official_statistic_snapshot"("source", "source_table", "metric", "geography_code", "period", "breakdown");
