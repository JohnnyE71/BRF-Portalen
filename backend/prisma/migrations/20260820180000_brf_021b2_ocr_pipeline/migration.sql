-- BRF-021B2: OCR-pipeline - OCR_RUNNING som en enkel DB-status för en
-- pågående körning (idempotens/lås), samt DocumentText.ocr_engine för
-- proveniens (motor+version) när extraction_method=OCR.
ALTER TYPE "DocumentStatus" ADD VALUE 'OCR_RUNNING';

ALTER TABLE "document_text" ADD COLUMN "ocr_engine" TEXT;
