import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { EnrichmentJobService } from './enrichment-job.service';
import {
  EnrichmentPreflightDto,
  StartEnrichmentRunDto,
} from './dto/enrichment-run.dto';

/**
 * BRF-059: enrichment-jobmotorn - asynkron, progress-spårad orkestrering av
 * den redan befintliga enrichment-kedjan över flera BRF:er. `preflight`
 * (DEL 18) är READ-ONLY och skapar ingen run. `POST /` (DEL 5) validerar,
 * beräknar preflight, skapar en PENDING-rad och returnerar OMEDELBART - det
 * faktiska arbetet körs asynkront i bakgrunden (`EnrichmentJobService.
 * createAndStart`). Frontend pollar `GET /:id`.
 */
@Controller('enrichment-runs')
export class EnrichmentJobController {
  constructor(private readonly service: EnrichmentJobService) {}

  @Post('preflight')
  preflight(@Body() dto: EnrichmentPreflightDto) {
    return this.service.preflight(dto.brfIds, dto.braveEligibleBrfIds);
  }

  @Post()
  start(@Body() dto: StartEnrichmentRunDto) {
    return this.service.createAndStart(
      dto.brfIds,
      dto.selectionLabel,
      dto.braveEligibleBrfIds,
    );
  }

  @Get(':id')
  getRun(@Param('id') id: string) {
    return this.service.getRun(id);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.service.cancel(id);
  }
}
