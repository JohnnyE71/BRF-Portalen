import { Module } from '@nestjs/common';
import { BrfModule } from '../brf/brf.module';
import { BrfDiscoveryModule } from '../brf-discovery/brf-discovery.module';
import { MunicipalityModule } from '../municipality/municipality.module';
import { SearchDiscoveryModule } from '../search-discovery/search-discovery.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

// BRF-UI-DASHBOARD: importerar BrfModule (BrfCompletenessService,
// redan exporterad) och BrfDiscoveryModule (ScbCoverageService, redan
// exporterad) för att återanvända completeness-/coverage-läsningen
// OFÖRÄNDRAD i den nya `getOverview()` - ingen parallell implementation.
// BRF-072C: MunicipalityModule (MunicipalityDiscoverySummaryService, samma
// "senaste SCB-count per kommun"-läsning som /brfs/discovery) för
// startsidans nya nationella SCB-jämförelse - ingen duplicerad aggregering.
// BRF-069: SearchDiscoveryModule (WebsiteReviewService.getQueueCounts(),
// redan byggd i BRF-072A/B) för Dashboardens nya webbplatssektion - ingen
// egen, parallell klassificeringslogik.
@Module({
  imports: [
    BrfModule,
    BrfDiscoveryModule,
    MunicipalityModule,
    SearchDiscoveryModule,
  ],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
