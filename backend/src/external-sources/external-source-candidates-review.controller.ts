import { Controller, Get, Query } from '@nestjs/common';
import { ExternalSourcesService } from './external-sources.service';
import { ListExternalSourceCandidatesDto } from './dto/list-external-source-candidates.dto';

/**
 * BRF-018: central, sidoöverskridande granskningskö för
 * ExternalSourceCandidate ("/external-sources/review" i frontend) - läser
 * över ALLA BRF:er, till skillnad från BrfExternalSourcesController som är
 * skopad till en enskild BRF. Godkänn/avvisa sker fortfarande via de
 * BEFINTLIGA, oförändrade endpointerna på ExternalSourceCandidatesController
 * (/external-source-candidates/:id/approve|reject) - denna controller är
 * enbart läsande.
 */
@Controller('external-sources/candidates')
export class ExternalSourceCandidatesReviewController {
  constructor(private readonly service: ExternalSourcesService) {}

  @Get()
  list(@Query() query: ListExternalSourceCandidatesDto) {
    return this.service.listCandidatesGlobal(query);
  }

  @Get('summary')
  summary() {
    return this.service.getCandidatesSummary();
  }
}
