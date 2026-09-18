import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { DocumentDiscoveryService } from './document-discovery.service';
import { AddDocumentCandidateDto } from './dto/add-document-candidate.dto';
import { CreateDocumentCandidatesFromPreviewDto } from './dto/preview-annual-report-discovery.dto';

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

  @Post('candidates')
  addManualCandidate(
    @Param('brfId') brfId: string,
    @Body() dto: AddDocumentCandidateDto,
  ) {
    return this.discoveryService.addManualCandidate(brfId, dto);
  }

  /**
   * BRF-024C DEL 9/10: kontrollerad kandidatgenerering FRÅN ett explicit
   * urval av URL:er ur en tidigare read-only preview (`POST
   * /document-discovery/preview`) - se
   * DocumentDiscoveryService.createCandidatesFromPreviewSelection().
   */
  @Post('candidates/from-preview')
  createCandidatesFromPreview(
    @Param('brfId') brfId: string,
    @Body() dto: CreateDocumentCandidatesFromPreviewDto,
  ) {
    return this.discoveryService.createCandidatesFromPreviewSelection(
      brfId,
      dto.urls,
    );
  }
}
