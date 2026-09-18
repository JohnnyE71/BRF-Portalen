-- CreateEnum
CREATE TYPE "PropertyDesignationOutcome" AS ENUM ('EXACT_MATCH', 'NO_MATCH', 'AMBIGUOUS', 'MUNICIPALITY_MISMATCH', 'PARSE_FAILED', 'SOURCE_INVALID', 'ALREADY_VERIFIED', 'CONFLICT', 'ERROR');

-- CreateTable
CREATE TABLE "property_designation_lookup" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "source_document_id" TEXT,
    "source_evidence_text" TEXT NOT NULL,
    "raw_designation" TEXT NOT NULL,
    "normalized_designation" TEXT NOT NULL,
    "lookup_municipality" TEXT,
    "trakt" TEXT,
    "block" TEXT,
    "enhet" INTEGER,
    "lantmateriet_object_id" TEXT,
    "registerenhetsreferens" TEXT,
    "outcome" "PropertyDesignationOutcome" NOT NULL,
    "method" TEXT NOT NULL,
    "looked_up_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_designation_lookup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "property_designation_lookup_brf_id_idx" ON "property_designation_lookup"("brf_id");

-- CreateIndex
CREATE INDEX "property_designation_lookup_outcome_idx" ON "property_designation_lookup"("outcome");

-- AddForeignKey
ALTER TABLE "property_designation_lookup" ADD CONSTRAINT "property_designation_lookup_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_designation_lookup" ADD CONSTRAINT "property_designation_lookup_source_document_id_fkey" FOREIGN KEY ("source_document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
