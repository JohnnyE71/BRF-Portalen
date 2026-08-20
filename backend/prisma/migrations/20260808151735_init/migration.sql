-- CreateEnum
CREATE TYPE "DataQuality" AS ENUM ('VERIFIED', 'CALCULATED', 'INFERRED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "ServiceType" AS ENUM ('BROADBAND', 'TV', 'OTHER');

-- CreateEnum
CREATE TYPE "PriceUnit" AS ENUM ('PER_APARTMENT_MONTH', 'TOTAL_MONTH', 'TOTAL_YEAR');

-- CreateEnum
CREATE TYPE "AgreementStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'TERMINATED', 'UPCOMING');

-- CreateEnum
CREATE TYPE "SourceType" AS ENUM ('DOCUMENT', 'WEBSITE', 'EMAIL', 'MANUAL_ENTRY', 'EXCEL_IMPORT', 'AI_INFERENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "SourceReliability" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('ANNUAL_REPORT', 'ECONOMIC_PLAN', 'BYLAWS', 'AGREEMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADED', 'TEXT_EXTRACTED', 'INDEXED');

-- CreateEnum
CREATE TYPE "ExtractionMethod" AS ENUM ('MANUAL', 'PDF_TEXT_LAYER', 'OCR');

-- CreateEnum
CREATE TYPE "FindingType" AS ENUM ('SUPPLIER_MENTION', 'CONTRACT_TERM', 'PRICE_MENTION', 'OTHER');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('UNVERIFIED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AgreementFieldName" AS ENUM ('START_DATE', 'END_DATE', 'NOTICE_PERIOD_MONTHS', 'CONTRACT_LENGTH_MONTHS');

-- CreateEnum
CREATE TYPE "AgreementServiceFieldName" AS ENUM ('SUPPLIER_ID', 'SPEED_DOWN', 'SPEED_UP', 'TV_PACKAGE_NAME', 'GROUP_AGREEMENT');

-- CreateEnum
CREATE TYPE "CalculationBasisType" AS ENUM ('TOTAL_AMOUNT', 'APARTMENT_COUNT', 'OTHER');

-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "managing_agent" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "managing_agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brf" (
    "id" TEXT NOT NULL,
    "organisation_number" TEXT,
    "name" TEXT NOT NULL,
    "municipality" TEXT,
    "county" TEXT,
    "address_care_of" TEXT,
    "address_street" TEXT,
    "postal_code" TEXT,
    "postal_city" TEXT,
    "apartment_count" INTEGER,
    "build_year" INTEGER,
    "renovation_year" INTEGER,
    "building_type" TEXT,
    "website" TEXT,
    "email" TEXT,
    "managing_agent_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brf_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_alias" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_alias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source" (
    "id" TEXT NOT NULL,
    "type" "SourceType" NOT NULL,
    "document_id" TEXT,
    "url" TEXT,
    "description" TEXT,
    "captured_at" TIMESTAMP(3),
    "captured_by_id" TEXT,
    "reliability" "SourceReliability",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_reference" (
    "id" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "page_number" INTEGER,
    "excerpt" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "source_reference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "name" TEXT,
    "start_date" DATE,
    "end_date" DATE,
    "notice_period_months" INTEGER,
    "contract_length_months" INTEGER,
    "status" "AgreementStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_field_evidence" (
    "id" TEXT NOT NULL,
    "agreement_id" TEXT NOT NULL,
    "field_name" "AgreementFieldName" NOT NULL,
    "value_date" DATE,
    "value_int" INTEGER,
    "data_quality" "DataQuality" NOT NULL,
    "source_reference_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT,
    "retracted_at" TIMESTAMP(3),

    CONSTRAINT "agreement_field_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_service" (
    "id" TEXT NOT NULL,
    "agreement_id" TEXT NOT NULL,
    "service_type" "ServiceType" NOT NULL,
    "supplier_id" TEXT,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "speed_down_mbps" INTEGER,
    "speed_up_mbps" INTEGER,
    "tv_package_name" TEXT,
    "group_agreement" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agreement_service_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_service_field_evidence" (
    "id" TEXT NOT NULL,
    "agreement_service_id" TEXT NOT NULL,
    "field_name" "AgreementServiceFieldName" NOT NULL,
    "value_supplier_id" TEXT,
    "value_int" INTEGER,
    "value_text" TEXT,
    "value_bool" BOOLEAN,
    "data_quality" "DataQuality" NOT NULL,
    "source_reference_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT,
    "retracted_at" TIMESTAMP(3),

    CONSTRAINT "agreement_service_field_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_record" (
    "id" TEXT NOT NULL,
    "agreement_id" TEXT,
    "agreement_service_id" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "unit" "PriceUnit" NOT NULL,
    "vat_included" BOOLEAN,
    "currency" TEXT NOT NULL DEFAULT 'SEK',
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "data_quality" "DataQuality" NOT NULL,
    "source_reference_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_calculation_basis" (
    "id" TEXT NOT NULL,
    "result_price_record_id" TEXT NOT NULL,
    "basis_type" "CalculationBasisType" NOT NULL,
    "numeric_value" DECIMAL(14,2) NOT NULL,
    "unit" TEXT,
    "source_reference_id" TEXT NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_calculation_basis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document" (
    "id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "document_type" "DocumentType" NOT NULL,
    "title" TEXT NOT NULL,
    "fiscal_year" INTEGER,
    "original_file_name" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "file_hash" TEXT NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADED',
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploaded_by_id" TEXT,

    CONSTRAINT "document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_text" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "raw_text" TEXT NOT NULL,
    "extraction_method" "ExtractionMethod",
    "extracted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_text_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extracted_finding" (
    "id" TEXT NOT NULL,
    "document_text_id" TEXT NOT NULL,
    "brf_id" TEXT NOT NULL,
    "finding_type" "FindingType" NOT NULL,
    "identified_supplier_id" TEXT,
    "identified_contract_length_months" INTEGER,
    "identified_price" DECIMAL(12,2),
    "ai_confidence" DOUBLE PRECISION,
    "verification_status" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "verified_by_id" TEXT,
    "verified_at" TIMESTAMP(3),
    "linked_agreement_id" TEXT,
    "source_reference_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extracted_finding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "managing_agent_name_key" ON "managing_agent"("name");

-- CreateIndex
CREATE UNIQUE INDEX "brf_organisation_number_key" ON "brf"("organisation_number");

-- CreateIndex
CREATE INDEX "brf_managing_agent_id_idx" ON "brf"("managing_agent_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_name_key" ON "supplier"("name");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_alias_alias_key" ON "supplier_alias"("alias");

-- CreateIndex
CREATE INDEX "supplier_alias_supplier_id_idx" ON "supplier_alias"("supplier_id");

-- CreateIndex
CREATE INDEX "source_document_id_idx" ON "source"("document_id");

-- CreateIndex
CREATE INDEX "source_reference_source_id_idx" ON "source_reference"("source_id");

-- CreateIndex
CREATE INDEX "agreement_brf_id_idx" ON "agreement"("brf_id");

-- CreateIndex
CREATE INDEX "agreement_field_evidence_agreement_id_field_name_idx" ON "agreement_field_evidence"("agreement_id", "field_name");

-- CreateIndex
CREATE INDEX "agreement_field_evidence_source_reference_id_idx" ON "agreement_field_evidence"("source_reference_id");

-- CreateIndex
CREATE INDEX "agreement_service_agreement_id_service_type_idx" ON "agreement_service"("agreement_id", "service_type");

-- CreateIndex
CREATE INDEX "agreement_service_supplier_id_idx" ON "agreement_service"("supplier_id");

-- CreateIndex
CREATE INDEX "agreement_service_field_evidence_agreement_service_id_field_idx" ON "agreement_service_field_evidence"("agreement_service_id", "field_name");

-- CreateIndex
CREATE INDEX "agreement_service_field_evidence_source_reference_id_idx" ON "agreement_service_field_evidence"("source_reference_id");

-- CreateIndex
CREATE INDEX "agreement_service_field_evidence_value_supplier_id_idx" ON "agreement_service_field_evidence"("value_supplier_id");

-- CreateIndex
CREATE INDEX "price_record_agreement_id_idx" ON "price_record"("agreement_id");

-- CreateIndex
CREATE INDEX "price_record_agreement_service_id_idx" ON "price_record"("agreement_service_id");

-- CreateIndex
CREATE INDEX "price_record_source_reference_id_idx" ON "price_record"("source_reference_id");

-- CreateIndex
CREATE INDEX "price_calculation_basis_result_price_record_id_idx" ON "price_calculation_basis"("result_price_record_id");

-- CreateIndex
CREATE INDEX "price_calculation_basis_source_reference_id_idx" ON "price_calculation_basis"("source_reference_id");

-- CreateIndex
CREATE INDEX "document_file_hash_idx" ON "document"("file_hash");

-- CreateIndex
CREATE UNIQUE INDEX "document_brf_id_file_hash_key" ON "document"("brf_id", "file_hash");

-- CreateIndex
CREATE UNIQUE INDEX "document_text_document_id_page_number_key" ON "document_text"("document_id", "page_number");

-- CreateIndex
CREATE INDEX "extracted_finding_document_text_id_idx" ON "extracted_finding"("document_text_id");

-- CreateIndex
CREATE INDEX "extracted_finding_brf_id_idx" ON "extracted_finding"("brf_id");

-- CreateIndex
CREATE INDEX "extracted_finding_identified_supplier_id_idx" ON "extracted_finding"("identified_supplier_id");

-- CreateIndex
CREATE INDEX "extracted_finding_linked_agreement_id_idx" ON "extracted_finding"("linked_agreement_id");

-- CreateIndex
CREATE INDEX "extracted_finding_source_reference_id_idx" ON "extracted_finding"("source_reference_id");

-- AddForeignKey
ALTER TABLE "brf" ADD CONSTRAINT "brf_managing_agent_id_fkey" FOREIGN KEY ("managing_agent_id") REFERENCES "managing_agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_alias" ADD CONSTRAINT "supplier_alias_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "supplier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source" ADD CONSTRAINT "source_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source" ADD CONSTRAINT "source_captured_by_id_fkey" FOREIGN KEY ("captured_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_reference" ADD CONSTRAINT "source_reference_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement" ADD CONSTRAINT "agreement_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_field_evidence" ADD CONSTRAINT "agreement_field_evidence_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "agreement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_field_evidence" ADD CONSTRAINT "agreement_field_evidence_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_field_evidence" ADD CONSTRAINT "agreement_field_evidence_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service" ADD CONSTRAINT "agreement_service_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "agreement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service" ADD CONSTRAINT "agreement_service_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service_field_evidence" ADD CONSTRAINT "agreement_service_field_evidence_agreement_service_id_fkey" FOREIGN KEY ("agreement_service_id") REFERENCES "agreement_service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service_field_evidence" ADD CONSTRAINT "agreement_service_field_evidence_value_supplier_id_fkey" FOREIGN KEY ("value_supplier_id") REFERENCES "supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service_field_evidence" ADD CONSTRAINT "agreement_service_field_evidence_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_service_field_evidence" ADD CONSTRAINT "agreement_service_field_evidence_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_record" ADD CONSTRAINT "price_record_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "agreement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_record" ADD CONSTRAINT "price_record_agreement_service_id_fkey" FOREIGN KEY ("agreement_service_id") REFERENCES "agreement_service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_record" ADD CONSTRAINT "price_record_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_calculation_basis" ADD CONSTRAINT "price_calculation_basis_result_price_record_id_fkey" FOREIGN KEY ("result_price_record_id") REFERENCES "price_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_calculation_basis" ADD CONSTRAINT "price_calculation_basis_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_text" ADD CONSTRAINT "document_text_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_document_text_id_fkey" FOREIGN KEY ("document_text_id") REFERENCES "document_text"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_brf_id_fkey" FOREIGN KEY ("brf_id") REFERENCES "brf"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_identified_supplier_id_fkey" FOREIGN KEY ("identified_supplier_id") REFERENCES "supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_verified_by_id_fkey" FOREIGN KEY ("verified_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_linked_agreement_id_fkey" FOREIGN KEY ("linked_agreement_id") REFERENCES "agreement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_finding" ADD CONSTRAINT "extracted_finding_source_reference_id_fkey" FOREIGN KEY ("source_reference_id") REFERENCES "source_reference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Handskrivna tillägg (kan inte uttryckas i Prisma schema-språket)
-- Se docs/ARCHITECTURE.md för motivering.
-- ---------------------------------------------------------------------------

-- XOR-constraint: ett PriceRecord hör till ANTINGEN ett Agreement ELLER ett
-- AgreementService, aldrig båda och aldrig inget.
ALTER TABLE "price_record"
    ADD CONSTRAINT "price_record_target_xor_check"
    CHECK (num_nonnulls("agreement_id", "agreement_service_id") = 1);

-- pg_trgm: fuzzy-matchning av leverantörsnamn (t.ex. "Tele2 Sverige AB" mot
-- "Tele2"), förberedelse för framtida SupplierAlias-matchning och sökning.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "supplier_name_trgm_idx" ON "supplier" USING gin ("name" gin_trgm_ops);
CREATE INDEX "supplier_alias_alias_trgm_idx" ON "supplier_alias" USING gin ("alias" gin_trgm_ops);

-- Fulltextsökning: genererad tsvector-kolumn (svensk konfiguration) + GIN-index
-- på document_text.raw_text. STORED generated column uppdateras automatiskt
-- av Postgres när raw_text ändras.
ALTER TABLE "document_text"
    ADD COLUMN "search_vector" tsvector
    GENERATED ALWAYS AS (to_tsvector('swedish', coalesce("raw_text", ''))) STORED;

CREATE INDEX "document_text_search_vector_idx" ON "document_text" USING gin ("search_vector");
