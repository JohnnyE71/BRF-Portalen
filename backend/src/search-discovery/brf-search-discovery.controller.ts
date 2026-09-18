import { Body, Controller, Param, Post } from '@nestjs/common';
import { SearchDiscoveryService } from './search-discovery.service';
import { CreateSearchCandidatesFromPreviewDto } from './dto/search-discovery.dto';

/**
 * DEL 25/26: kontrollerad kandidatgenerering FÖR EN BRF, i TVÅ separata
 * åtgärder ("Skapa webbkällkandidater"/"Skapa dokumentkandidater") - ingen
 * kombinerad "godkänn allt"-endpoint, och inget default-urval (frontend
 * MÅSTE skicka ett explicit `urls`-urval, se DTO:ns @ArrayMinSize(1)).
 * Servern omvaliderar alltid live mot en färsk sökning innan något skapas -
 * se SearchDiscoveryService.createCandidatesFromSelection().
 */
@Controller('brfs/:brfId/search-discovery')
export class BrfSearchDiscoveryController {
  constructor(
    private readonly searchDiscoveryService: SearchDiscoveryService,
  ) {}

  @Post('candidates/websites/from-preview')
  createWebsiteCandidates(
    @Param('brfId') brfId: string,
    @Body() dto: CreateSearchCandidatesFromPreviewDto,
  ) {
    return this.searchDiscoveryService.createWebsiteCandidatesFromSelection(
      brfId,
      dto.urls,
    );
  }

  @Post('candidates/annual-reports/from-preview')
  createDocumentCandidates(
    @Param('brfId') brfId: string,
    @Body() dto: CreateSearchCandidatesFromPreviewDto,
  ) {
    return this.searchDiscoveryService.createDocumentCandidatesFromSelection(
      brfId,
      dto.urls,
    );
  }
}
