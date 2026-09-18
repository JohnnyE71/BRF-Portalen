import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ScbPopulationDiscoveryService } from './scb-population-discovery.service';
import {
  CreateCandidatesFromMissingDto,
  ListScbPopulationRunsDto,
  ListScbPreviewRunsDto,
  PreviewScbPopulationDiscoveryDto,
  StartScbPopulationDiscoveryDto,
} from './dto/scb-population-discovery.dto';

/**
 * BRF-023B DEL 13: eget namnrymd `/scb-discovery` - medvetet SKILT från
 * `/brf-discovery` (svenskbrf.se, se BrfPopulationDiscoveryController) så
 * att frontend-källvalet (DEL 14) alltid vet exakt vilken källa ett svar
 * kommer från, och så att denna sprint inte behöver röra den befintliga
 * controllern alls.
 */
@Controller('scb-discovery')
export class ScbPopulationDiscoveryController {
  constructor(private readonly service: ScbPopulationDiscoveryService) {}

  @Get('config')
  getConfig() {
    return this.service.getScbConfig();
  }

  @Post('previews')
  startPreview(@Body() dto: PreviewScbPopulationDiscoveryDto) {
    return this.service.startScbPreview(dto.municipality);
  }

  @Get('previews')
  listPreviewRuns(@Query() query: ListScbPreviewRunsDto) {
    return this.service.listScbPreviewRuns(query);
  }

  @Get('previews/:id')
  getPreviewRun(@Param('id') id: string) {
    return this.service.getScbPreviewRun(id);
  }

  @Get('previews/:id/items')
  getPreviewItems(@Param('id') id: string) {
    return this.service.getScbPreviewItems(id);
  }

  @Post('previews/:id/cancel')
  cancelPreview(@Param('id') id: string) {
    return this.service.cancelScbPreview(id);
  }

  /**
   * BRF-024A DEL 7-11/22: skapar `BrfCandidate` ENDAST för ett explicit
   * urval av MISSING-poster (NEW_CANDIDATE_POTENTIAL) från en tidigare
   * COMPLETED förhandsgranskning - gör ALDRIG en ny SCB-hämtning.
   */
  @Post('previews/:id/create-candidates')
  createCandidatesFromMissing(
    @Param('id') id: string,
    @Body() dto: CreateCandidatesFromMissingDto,
  ) {
    return this.service.createCandidatesFromMissing(
      id,
      dto.organisationNumbers,
    );
  }

  // DEL 18: "Skapa kandidater från SCB" - explicit, aldrig automatisk.
  @Post('runs')
  start(@Body() dto: StartScbPopulationDiscoveryDto) {
    return this.service.startScbDiscovery(dto.municipality);
  }

  @Get('runs')
  listRuns(@Query() query: ListScbPopulationRunsDto) {
    return this.service.listScbRuns(query);
  }

  @Get('runs/:id')
  getRun(@Param('id') id: string) {
    return this.service.getScbRun(id);
  }

  // BRF-052 DEL 2: "Hitta nya BRF-kandidater" - SCB som primär
  // populationskälla + SvenskBrf som kompletterande andra pass, EN
  // körning. Registrerad FÖRE 'combined-runs/:id' av samma skäl som
  // 'previews'/'previews/:id' ovan (route-matchningsordning).
  @Post('combined-runs')
  startCombined(@Body() dto: StartScbPopulationDiscoveryDto) {
    return this.service.startCombinedDiscovery(dto.municipality);
  }

  @Get('combined-runs')
  listCombinedRuns(@Query() query: ListScbPopulationRunsDto) {
    return this.service.listCombinedRuns(query);
  }

  @Get('combined-runs/:id')
  getCombinedRun(@Param('id') id: string) {
    return this.service.getCombinedRun(id);
  }
}
