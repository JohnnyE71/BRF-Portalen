import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { BrfPopulationDiscoveryService } from './brf-population-discovery.service';
import {
  ListPopulationRunsDto,
  PreviewPopulationDiscoveryDto,
  StartPopulationDiscoveryDto,
} from './dto/population-discovery.dto';

/**
 * BRF-019B: Population Discovery-orkestrering (preview/starta/historik).
 * Skiljs medvetet från BulkDiscoveryController (`/discovery/bulk`, BRF-017)
 * - den kör document/external source-discovery för REDAN KÄNDA BRF:er,
 * denna hittar HELT NYA/okända BRF:er inom ett geografiskt scope.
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

  @Post('preview')
  preview(@Body() dto: PreviewPopulationDiscoveryDto) {
    return this.service.preview(dto.municipality);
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
