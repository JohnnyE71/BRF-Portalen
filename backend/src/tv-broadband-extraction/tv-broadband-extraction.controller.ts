import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { TvBroadbandExtractionService } from './tv-broadband-extraction.service';
import { ListFindingsDto } from './dto/list-findings.dto';
import { ApproveFindingDto } from './dto/approve-finding.dto';
import { RunBatchDto } from './dto/run-batch.dto';

/**
 * BRF-025B DEL 22/32/34: central granskningskö för TV-/bredbandsfynd,
 * samma mönster som `/document-candidates` (BRF-004). `analyze` är
 * READ-ONLY (Pilot A, DEL 32/33); `persist` skapar granskningsbara
 * ExtractedFinding-rader (Pilot B, DEL 34) - INGEN av dem skapar
 * Agreement/AgreementService.
 */
@Controller('tv-broadband-findings')
export class TvBroadbandExtractionController {
  constructor(private readonly service: TvBroadbandExtractionService) {}

  @Get('analyze/:brfId')
  analyzeReadOnly(@Param('brfId') brfId: string) {
    return this.service.analyzeBrfReadOnly(brfId);
  }

  @Post('analyze/:brfId/persist')
  persist(@Param('brfId') brfId: string) {
    return this.service.persistFindingsForBrf(brfId);
  }

  // BRF-025D DEL 6: den kontrollerade batch-executorn - deterministiskt
  // urval (brfIds) eller ett explicit dokumenturval (documentIds), aldrig
  // ny discovery/OCR/SearchProvider (DEL 7/8).
  @Post('batch')
  runBatch(@Body() dto: RunBatchDto) {
    return this.service.runBatch(dto);
  }

  @Get()
  list(@Query() query: ListFindingsDto) {
    return this.service.listFindings(query);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  // BRF-025C DEL 2/8: read-only - föreslår ENDAST, kopplar aldrig något.
  @Get(':id/match-candidates')
  matchCandidates(@Param('id') id: string) {
    return this.service.getMatchCandidates(id);
  }

  @Get(':id/compare/:agreementServiceId')
  compareFields(
    @Param('id') id: string,
    @Param('agreementServiceId') agreementServiceId: string,
  ) {
    return this.service.compareFieldsForExistingService(id, agreementServiceId);
  }

  @Post(':id/approve')
  approve(@Param('id') id: string, @Body() dto: ApproveFindingDto) {
    return this.service.approveFinding(id, dto);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string) {
    return this.service.rejectFinding(id);
  }
}
