-- BRF-024E0: additiv, fristående usage-loggmodell för SearchProvider-
-- körningar (kostnads-/säkerhetsmodell ovanpå BRF-024D/024E). Ingen
-- FK mot Brf - municipalityCode/-Name är medvetet denormaliserade strängar
-- (samma mönster som BrfPopulationDiscoveryRun.municipalityCode), eftersom
-- en rad summerar en HEL batch-körning, inte en enskild BRF.

-- CreateTable
CREATE TABLE "search_provider_usage" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "request_count" INTEGER NOT NULL,
    "success_count" INTEGER NOT NULL,
    "failure_count" INTEGER NOT NULL,
    "cost_per_1000_requests_sek_at_run_time" DOUBLE PRECISION NOT NULL,
    "estimated_cost_sek" DOUBLE PRECISION NOT NULL,
    "municipality_code" TEXT,
    "municipality_name" TEXT,
    "brf_count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_provider_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "search_provider_usage_provider_idx" ON "search_provider_usage"("provider");

-- CreateIndex
CREATE INDEX "search_provider_usage_created_at_idx" ON "search_provider_usage"("created_at");

-- CreateIndex
CREATE INDEX "search_provider_usage_municipality_code_idx" ON "search_provider_usage"("municipality_code");
