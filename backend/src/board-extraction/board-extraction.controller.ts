import { Controller, Param, Post } from '@nestjs/common';
import { BoardObservationService } from './board-observation.service';

/**
 * BRF-021B: manuellt utlöst styrelseextraktion från ett redan importerat
 * Document.
 *
 * BRF-114: endpointen skriver INTE längre BoardMember direkt. Den kör
 * observationsextraktionen (ExtractedFinding BOARD_MEMBER_MENTION/
 * BOARD_EXCLUDED_PERSON_MENTION) som sedan granskas och godkänns explicit i
 * styrelsegranskningen. Svarsformen är bakåtkompatibel med det äldre UI:t
 * (sectionFound/pageNumber/membersFound) - membersCreated/membersUpdated är
 * alltid 0 eftersom ingen BoardMember skrivs här. Den maskinella vägen
 * (`WorkQueueExecutorService` EXTRACT_BOARD -> `BoardExtractionService.
 * runForDocument()`) är oförändrad och dokumenterad som separat.
 */
@Controller('documents/:documentId/board-extraction')
export class BoardExtractionController {
  constructor(private readonly observations: BoardObservationService) {}

  @Post('run')
  async run(@Param('documentId') documentId: string) {
    const r = await this.observations.runForDocument(documentId);
    return {
      documentId: r.documentId,
      reportingYear: r.fiscalYear,
      sectionFound: r.sectionsFound > 0,
      pageNumber: r.pagesConsidered[0] ?? null,
      membersFound: r.membersFound,
      membersCreated: 0,
      membersUpdated: 0,
      contactsFound: 0,
      contactsCreated: 0,
      contactsUpdated: 0,
      observations: r,
    };
  }
}
