import { Controller, Param, Post } from '@nestjs/common';
import { AnnualReportExtractionService } from './annual-report-extraction.service';

/**
 * BRF-059 DEL 16: den tidigare saknade, reachable endpointen för
 * `AnnualReportExtractionService.analyzeAndPersist()` (BRF-041A: nyckeltal/
 * fastighetsfakta/lån/förvaltare-extraktion) - fram till BRF-058/059 kunde
 * denna tjänst ENDAST anropas från integrationstester. Samma "manuellt
 * utlöst, ingen schemaläggning"-princip som `board-extraction.controller.ts`
 * (BRF-021B) - anropas på ett redan importerat, textextraherat Document.
 * Skriver ALDRIG Agreement/AgreementService/masterdata direkt (se
 * annual-report-extraction.service.ts - resultatet är ExtractedFinding-rader
 * som väntar på mänsklig granskning/apply, exakt samma observation/apply-
 * separation som redan gäller för styrelse-/kontaktfynd).
 */
@Controller('documents/:documentId/annual-report-extraction')
export class AnnualReportExtractionController {
  constructor(private readonly service: AnnualReportExtractionService) {}

  @Post('run')
  run(@Param('documentId') documentId: string) {
    return this.service.analyzeAndPersist(documentId);
  }
}
