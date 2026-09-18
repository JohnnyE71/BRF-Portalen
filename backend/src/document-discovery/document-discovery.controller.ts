import {
  Body,
  Controller,
  Get,
  GoneException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { DocumentDiscoveryService } from './document-discovery.service';
import { ListDocumentCandidatesDto } from './dto/list-document-candidates.dto';
import { RejectDocumentCandidateDto } from './dto/reject-document-candidate.dto';
import { PreviewAnnualReportDiscoveryDto } from './dto/preview-annual-report-discovery.dto';
import { StartBatchImportDto } from './dto/start-batch-import.dto';

/**
 * Läsande API för dokumentkandidater + kompatibilitet för det äldre
 * granskningsflödet ("Dokument → Dokumentkandidater").
 *
 * BRF-113B §20: de två SKRIVANDE import-endpointsen här (`:id/approve`,
 * `batch-import`) är avvecklade. De importerade utan preview, utan
 * kandidatlås, utan audit och utan explicit commit - en konkurrerande
 * skrivväg vid sidan av dokumentinkorgen (BRF-113/113A). De svarar nu
 * HTTP 410 med en pekare till den kanoniska vyn och rör ALDRIG kandidaten
 * (inte ens `FAILED`/`notes` som den gamla robots-spärren skrev).
 *
 * Tjänstemetoderna `approveAndImport()`/`startBatchImport()` finns kvar:
 * den automatiska enrichment-pipelinen (`EnrichmentJobService`) och
 * pilot-CLI:er anropar dem direkt, med samma robots-policy som förut. Det
 * är en separat, redan etablerad maskinell väg - inte det mänskliga
 * granskningsflödet - och rörs inte av denna sprint.
 *
 * Listning, enskild kandidat, avvisning, discovery-preview och
 * batch-körningarnas STATUS är oförändrade (läsande/ofarliga).
 */
@Controller('document-candidates')
export class DocumentDiscoveryController {
  constructor(private readonly discoveryService: DocumentDiscoveryService) {}

  /**
   * BRF-024C DEL 8: batchad, READ-ONLY preview över flera BRF:er samtidigt
   * - registrerad FÖRE `:id` nedan (en statisk sökväg måste registreras
   * före en `:param`-sökväg med samma antal segment).
   */
  @Post('preview')
  previewAnnualReportDiscovery(@Body() dto: PreviewAnnualReportDiscoveryDto) {
    return this.discoveryService.previewAnnualReportDiscovery(dto.brfIds);
  }

  /** @deprecated BRF-113B §20 - se klasskommentaren. Importerar inte längre. */
  @Post('batch-import')
  startBatchImport(@Body() _dto: StartBatchImportDto) {
    throw new GoneException({
      code: 'LEGACY_IMPORT_DEPRECATED',
      message:
        'Batch-import av dokumentkandidater är avvecklad. Granska och importera dokument i Dokumentfynd (/documents/inbox) - varje import förhandsgranskas, verifieras och godkänns där.',
      inboxPath: '/documents/inbox',
    });
  }

  @Get('batch-import/runs/latest')
  getLatestBatchImportRun() {
    return this.discoveryService.getLatestBatchImportRun();
  }

  @Get('batch-import/runs/:runId')
  getBatchImportRun(@Param('runId') runId: string) {
    return this.discoveryService.getBatchImportRun(runId);
  }

  @Get()
  list(@Query() query: ListDocumentCandidatesDto) {
    return this.discoveryService.listCandidates(query);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.discoveryService.findOne(id);
  }

  /** @deprecated BRF-113B §20 - se klasskommentaren. Importerar inte längre. */
  @Post(':id/approve')
  approve(@Param('id') id: string) {
    throw new GoneException({
      code: 'LEGACY_IMPORT_DEPRECATED',
      message:
        'Direktimport av dokumentkandidater är avvecklad. Öppna kandidaten i Dokumentfynd (/documents/inbox) - där förhandsgranskas, verifieras och godkänns importen.',
      inboxPath: `/documents/inbox?candidate=${encodeURIComponent(id)}`,
    });
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectDocumentCandidateDto) {
    return this.discoveryService.reject(id, undefined, dto.reason);
  }
}
