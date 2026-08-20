import { Module } from '@nestjs/common';
import { StatisticsController } from './statistics.controller';
import { StatisticsService } from './statistics.service';
import { ScbStatisticsClient } from './scb/scb-statistics-client';
import { ScbRefreshService } from './scb/scb-refresh.service';

@Module({
  controllers: [StatisticsController],
  providers: [StatisticsService, ScbStatisticsClient, ScbRefreshService],
  // BRF-019I2: ScbStatisticsClient återanvänds av MunicipalityModule för
  // det officiella kommunregistret - samma retry/rate-limit-infrastruktur,
  // ingen duplicerad SCB-klient.
  exports: [ScbStatisticsClient],
})
export class StatisticsModule {}
