import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { StatisticsService } from './statistics.service';
import { ScbRefreshService } from './scb/scb-refresh.service';
import { GetTimeSeriesDto } from './dto/get-timeseries.dto';

/**
 * BRF-020C DEL 7/8: manuell refresh (ingen schemaläggning i v1, §DEL 7)
 * plus read-only endpoints som STATISTIK-frontend använder. Frontend
 * känner aldrig till SCB-tabell-id:n eller json-stat2 (§DEL 8).
 */
@Controller('statistics')
export class StatisticsController {
  constructor(
    private readonly statisticsService: StatisticsService,
    private readonly scbRefreshService: ScbRefreshService,
  ) {}

  @Post('refresh/scb')
  refreshScb() {
    return this.scbRefreshService.refresh();
  }

  @Get('overview')
  getOverview() {
    return this.statisticsService.getOverview();
  }

  @Get('municipalities')
  getMunicipalities() {
    return this.statisticsService.getAllMunicipalitiesStatistics();
  }

  @Get('municipalities/:code')
  async getMunicipality(@Param('code') code: string) {
    const result = await this.statisticsService.getMunicipalityStatistics(code);
    if (!result) {
      throw new NotFoundException(`Ingen känd kommun med kod "${code}".`);
    }
    return result;
  }

  @Get('timeseries')
  getTimeSeries(@Query() query: GetTimeSeriesDto) {
    return this.statisticsService.getTimeSeries(
      query.metric,
      query.geographyCode,
    );
  }
}
