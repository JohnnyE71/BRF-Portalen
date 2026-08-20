import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ExternalSourcesService } from './external-sources.service';
import { AddExternalSourceCandidateDto } from './dto/add-external-source-candidate.dto';

/**
 * Per-BRF-vy: "Sök efter nya källor"-knappen samt kandidatlistan för just
 * denna BRF. Ingen schemalagd crawling - bara manuellt triggade körningar,
 * samma princip som document-discovery.
 */
@Controller('brfs/:brfId/external-sources')
export class BrfExternalSourcesController {
  constructor(private readonly service: ExternalSourcesService) {}

  @Post('discover')
  runDiscovery(@Param('brfId') brfId: string) {
    return this.service.runDiscovery(brfId);
  }

  @Get('runs/latest')
  getLatestRun(@Param('brfId') brfId: string) {
    return this.service.getLatestRunForBrf(brfId);
  }

  @Get('candidates')
  listCandidates(@Param('brfId') brfId: string) {
    return this.service.listCandidatesForBrf(brfId);
  }

  @Post('candidates')
  addManualCandidate(
    @Param('brfId') brfId: string,
    @Body() dto: AddExternalSourceCandidateDto,
  ) {
    return this.service.addManualCandidate(brfId, dto);
  }
}
