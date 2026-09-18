-- NOTE (BRF-120B): en orelaterad drift-rad för document_text.search_vector
-- (samma redan kända, ofarliga generated-column-avvikelse som redan
-- dokumenterad i 20260908090000_brf_059_enrichment_run och
-- 20260909072705_brf_117d_physical_identity_persistence) togs medvetet bort
-- härifrån - den hör inte till denna migration.

-- CreateTable
CREATE TABLE "brf_property_address" (
    "id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,
    "lantmateriet_object_id" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "postal_code" TEXT,
    "city" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_property_address_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "brf_property_address_property_id_lantmateriet_object_id_key" ON "brf_property_address"("property_id", "lantmateriet_object_id");

-- AddForeignKey
ALTER TABLE "brf_property_address" ADD CONSTRAINT "brf_property_address_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "brf_property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

