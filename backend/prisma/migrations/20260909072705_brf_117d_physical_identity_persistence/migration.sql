-- CreateEnum
CREATE TYPE "PhysicalIdentityStatus" AS ENUM ('VERIFIED', 'CANDIDATE', 'CONFLICT', 'UNRESOLVED');

-- NOTE (BRF-117D): en orelaterad drift-rad för document_text.search_vector
-- (samma redan kända, ofarliga generated-column-avvikelse som redan
-- dokumenterad i 20260908090000_brf_059_enrichment_run) togs medvetet bort
-- härifrån - den hör inte till denna migration och rör en helt annan tabell.

-- CreateTable
CREATE TABLE "brf_physical_address" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "status" "PhysicalIdentityStatus" NOT NULL,
    "street" TEXT,
    "postal_code" TEXT,
    "city" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "lantmateriet_object_id" TEXT,
    "address_source" TEXT NOT NULL,
    "property_source" TEXT,
    "building_source" TEXT,
    "notes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "first_verified_at" TIMESTAMP(3),
    "last_verified_at" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_check_outcome" "PhysicalIdentityStatus" NOT NULL,
    "last_check_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_physical_address_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brf_property" (
    "id" TEXT NOT NULL,
    "physical_address_id" TEXT NOT NULL,
    "lantmateriet_object_id" TEXT NOT NULL,
    "designation" TEXT,
    "municipality" TEXT,
    "geometry" JSONB,
    "areal_sqm" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_property_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brf_building" (
    "id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,
    "lantmateriet_object_id" TEXT NOT NULL,
    "centroid_lat" DOUBLE PRECISION,
    "centroid_lng" DOUBLE PRECISION,
    "geometry" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_building_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "brf_physical_address_brf_id_key" ON "brf_physical_address"("brf_id");

-- CreateIndex
CREATE UNIQUE INDEX "brf_property_physical_address_id_lantmateriet_object_id_key" ON "brf_property"("physical_address_id", "lantmateriet_object_id");

-- CreateIndex
CREATE UNIQUE INDEX "brf_building_property_id_lantmateriet_object_id_key" ON "brf_building"("property_id", "lantmateriet_object_id");

-- AddForeignKey
ALTER TABLE "brf_physical_address" ADD CONSTRAINT "brf_physical_address_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_property" ADD CONSTRAINT "brf_property_physical_address_id_fkey" FOREIGN KEY ("physical_address_id") REFERENCES "brf_physical_address"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brf_building" ADD CONSTRAINT "brf_building_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "brf_property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

