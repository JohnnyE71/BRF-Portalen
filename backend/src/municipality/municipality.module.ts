import { Module } from '@nestjs/common';
import { StatisticsModule } from '../statistics/statistics.module';
import { BrfDiscoveryModule } from '../brf-discovery/brf-discovery.module';
import { MunicipalityRegistryService } from './municipality-registry.service';
import { MunicipalityDiscoverySummaryService } from './municipality-discovery-summary.service';
import { MunicipalityController } from './municipality.controller';

// BRF-019I2: importerar StatisticsModule enbart för att återanvända
// ScbStatisticsClient (samma retry/rate-limit-infrastruktur som BRF-020C
// redan byggde) - ingen egen, duplicerad SCB-klient.
// BRF-UI-DISCOVERY-SOURCE: importerar BrfDiscoveryModule enbart för att
// återanvända dess redan exporterade ScbCoverageService (samma mönster som
// DashboardModule) - ingen duplicerad SCB-täckningslogik.
@Module({
  imports: [StatisticsModule, BrfDiscoveryModule],
  controllers: [MunicipalityController],
  providers: [MunicipalityRegistryService, MunicipalityDiscoverySummaryService],
  // BRF-072C: MunicipalityDiscoverySummaryService exporteras nu också -
  // DashboardModule återanvänder dess list() (samma "senaste SCB-count per
  // kommun"-logik som /brfs/discovery redan använder) för startsidans
  // nationella SCB-jämförelse, i stället för en duplicerad aggregering.
  exports: [MunicipalityRegistryService, MunicipalityDiscoverySummaryService],
})
export class MunicipalityModule {}
