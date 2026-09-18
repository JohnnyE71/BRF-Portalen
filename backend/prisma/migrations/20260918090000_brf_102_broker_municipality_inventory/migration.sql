-- BRF-102: cache av en mäklares kommunannonsindex (discovery-cache, aldrig produktdata).
CREATE TYPE "BrokerInventoryStatus" AS ENUM ('SUCCESS', 'PARTIAL', 'FAILED');

CREATE TABLE "broker_municipality_inventory" (
    "id" TEXT NOT NULL,
    "broker" TEXT NOT NULL,
    "municipality_code" TEXT NOT NULL,
    "municipality_name" TEXT NOT NULL,
    "status" "BrokerInventoryStatus" NOT NULL,
    "checked_urls" JSONB NOT NULL,
    "listings" JSONB NOT NULL,
    "listing_count" INTEGER NOT NULL,
    "requests_used" INTEGER NOT NULL,
    "retrieved_at" TIMESTAMP(3) NOT NULL,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "broker_municipality_inventory_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "broker_municipality_inventory_broker_municipality_code_key"
    ON "broker_municipality_inventory"("broker", "municipality_code");

CREATE INDEX "broker_municipality_inventory_retrieved_at_idx"
    ON "broker_municipality_inventory"("retrieved_at");
