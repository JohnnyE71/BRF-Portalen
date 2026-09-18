-- BRF-021B: BoardMember.reportingYear - strikt räkenskapsårsnyckel för
-- dokumentbaserade styrelsefynd (skiljt från termYear, som är webbkällors
-- fritextnotation). Se schema.prisma-kommentaren på fältet.
ALTER TABLE "board_member" ADD COLUMN     "reporting_year" INTEGER;

CREATE INDEX "board_member_document_id_reporting_year_idx" ON "board_member"("document_id", "reporting_year");
