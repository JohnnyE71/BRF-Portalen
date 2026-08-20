import { Controller, Get, Param, Post } from '@nestjs/common';
import { DocumentDiscoveryService } from './document-discovery.service';

/**
 * Per-BRF-vy: manuell utlösning av dokumentsökning ("Sök dokument"-knappen
 * på BRF-sidan) samt kandidatlistan/senaste körningen för just denna BRF.
 * Ingen schemalagd crawling - bara manuellt triggade körningar (BRF-004).
 */
@Controller('brfs/:brfId/document-discovery')
export class BrfDocumentCandidatesController {
  constructor(private readonly discoveryService: DocumentDiscoveryService) {}

  @Post('runs')
  runDiscovery(@Param('brfId') brfId: string) {
    return this.discoveryService.runDiscovery(brfId);
  }

  @Get('runs/latest')
  getLatestRun(@Param('brfId') brfId: string) {
    return this.discoveryService.getLatestRunForBrf(brfId);
  }

  @Get('candidates')
  listCandidates(@Param('brfId') brfId: string) {
    return this.discoveryService.listCandidates({
      brfId,
      sortBy: 'relevanceScore',
      sortOrder: 'desc',
      pageSize: 100,
    });
  }
}
