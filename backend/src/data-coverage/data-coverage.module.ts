import { Module } from '@nestjs/common';
import { SearchDiscoveryModule } from '../search-discovery/search-discovery.module';
import { BoardCoverageService } from './board-coverage.service';
import { ManagingAgentCoverageService } from './managing-agent-coverage.service';
import { DataCoverageSummaryService } from './data-coverage-summary.service';
import { DataCoverageController } from './data-coverage.controller';

/**
 * BRF-040A: importerar `SearchDiscoveryModule` ENDAST för dess redan
 * exporterade `DocumentCoverageService` (DEL 12 - återanvänd, duplicera
 * inte) - ingen ny dokumenttäckningslogik byggs här.
 *
 * BRF-043: `ManagingAgentCoverageService` (DEL 6, ny) och
 * `DataCoverageSummaryService` (DEL 2, ny - orkestrerar de tre
 * kategori-tjänsterna) tillagda enligt samma princip.
 */
@Module({
  imports: [SearchDiscoveryModule],
  controllers: [DataCoverageController],
  providers: [
    BoardCoverageService,
    ManagingAgentCoverageService,
    DataCoverageSummaryService,
  ],
})
export class DataCoverageModule {}
