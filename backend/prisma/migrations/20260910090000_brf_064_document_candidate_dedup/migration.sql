-- BRF-064 DEL 1-3: DocumentCandidate.importedDocumentId ska INTE längre
-- vara unikt. Två OLIKA kandidat-URL:er för SAMMA BRF kan legitimt peka på
-- byte-identiskt PDF-innehåll (t.ex. en omdirigering, eller samma fil
-- länkad två gånger under olika etiketter på källans sida) -
-- createDocumentFromBuffer()s egna brfId+fileHash-dedup återanvänder då
-- korrekt SAMMA Document för båda kandidaterna. Ett @unique-krav här
-- gjorde det omöjligt att länka en ANDRA kandidat till ett redan
-- importerat Document (verifierat: Riksbyggen Brf Mölndalshus nr 3,
-- BRF-063).

-- DropIndex
DROP INDEX "document_candidate_imported_document_id_key";

-- CreateIndex (vanligt, icke-unikt index - bevarar query-prestanda)
CREATE INDEX "document_candidate_imported_document_id_idx" ON "document_candidate"("imported_document_id");
