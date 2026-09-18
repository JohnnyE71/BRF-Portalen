import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { BrfPopulationDiscoveryService } from './brf-population-discovery.service';
import {
  ListPopulationRunsDto,
  ListPreviewRunsDto,
  PreviewPopulationDiscoveryDto,
  StartPopulationDiscoveryDto,
} from './dto/population-discovery.dto';

/**
 * BRF-019B: Population Discovery-orkestrering (preview/starta/historik).
 * Skiljs medvetet från BulkDiscoveryController (`/discovery/bulk`, BRF-017)
 * - den kör document/external source-discovery för REDAN KÄNDA BRF:er,
 * denna hittar HELT NYA/okända BRF:er inom ett geografiskt scope.
 *
 * BRF-019J DEL 14: den tidigare SYNKRONA `POST /brf-discovery/preview`
 * (singular, BRF-019B/H/I) är BORTTAGEN - en Göteborg-preview tog >17
 * minuter och höll HTTP-anslutningen öppen hela tiden (se sprintuppdragets
 * bakgrund). Ersatt av `/brf-discovery/previews` (plural) - ett riktigt,
 * asynkront, persistent jobb enligt SAMMA mönster som `/runs` nedan.
 * Ingen parallell preview-motor: `getPreviewRun`/`getPreviewItems` läser
 * samma BrfPopulationDiscoveryRun-tabell (mode=PREVIEW) som `/runs` läser
 * (mode=DISCOVERY), se BrfPopulationDiscoveryService.
 */
@Controller('brf-discovery')
export class BrfPopulationDiscoveryController {
  constructor(private readonly service: BrfPopulationDiscoveryService) {}

  // BRF-019H DEL 13: registrerad FÖRE 'runs/:id' vore inte ens ett problem
  // här (annan path-prefix), men placeras överst av läsbarhetsskäl - detta
  // är det enda GET-endpointet utan path-parameter i denna controller.
  @Get('config')
  getConfig() {
    return this.service.getConfig();
  }

  // BRF-019J DEL 4: svarar OMEDELBART med { id, status: 'PENDING' } - crawlen
  // körs i bakgrunden, se BrfPopulationDiscoveryService.startPreview().
  @Post('previews')
  startPreview(@Body() dto: PreviewPopulationDiscoveryDto) {
    return this.service.startPreview(dto.municipality);
  }

  // BRF-019J DEL 14: registrerad FÖRE 'previews/:id' av samma skäl som
  // 'config' ovan.
  @Get('previews')
  listPreviewRuns(@Query() query: ListPreviewRunsDto) {
    return this.service.listPreviewRuns(query);
  }

  @Get('previews/:id')
  getPreviewRun(@Param('id') id: string) {
    return this.service.getPreviewRun(id);
  }

  @Get('previews/:id/items')
  getPreviewItems(@Param('id') id: string) {
    return this.service.getPreviewItems(id);
  }

  @Post('previews/:id/cancel')
  cancelPreview(@Param('id') id: string) {
    return this.service.cancelPreview(id);
  }

  @Post('runs')
  start(@Body() dto: StartPopulationDiscoveryDto) {
    return this.service.start(dto.municipality);
  }

  @Get('runs')
  listRuns(@Query() query: ListPopulationRunsDto) {
    return this.service.listRuns(query);
  }

  @Get('runs/:id')
  getRun(@Param('id') id: string) {
    return this.service.getRun(id);
  }
}
