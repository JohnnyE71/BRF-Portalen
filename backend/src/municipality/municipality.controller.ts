import { Controller, Get, Post } from '@nestjs/common';
import { MunicipalityRegistryService } from './municipality-registry.service';
import { MunicipalityDiscoverySummaryService } from './municipality-discovery-summary.service';

/**
 * BRF-019I2: read-only kommunregister + manuell refresh (ingen
 * schemaläggning, §DEL 13). Fristående från discovery/statistics - kan
 * återanvändas av flera framtida sidor (§DEL 11).
 */
@Controller('municipalities')
export class MunicipalityController {
  constructor(
    private readonly registry: MunicipalityRegistryService,
    private readonly discoverySummary: MunicipalityDiscoverySummaryService,
  ) {}

  @Get()
  list() {
    return this.registry.list();
  }

  @Post('refresh')
  refresh() {
    return this.registry.refresh();
  }

  // BRF-UI-DISCOVERY-SOURCE DEL 23: read-only, ingen extern SCB-hämtning -
  // se MunicipalityDiscoverySummaryService för den batchade querymodellen.
  @Get('discovery-summary')
  discoverySummaryList() {
    return this.discoverySummary.list();
  }

  // UI/DATA-FIX DEL 7: EXPLICIT, mänskligt triggad uppdatering av SCB
  // BRF-antal för samtliga 290 kommuner - körs ALDRIG automatiskt vid
  // sidladdning av discovery-summary ovan.
  @Post('discovery-summary/refresh-scb-counts')
  refreshScbCounts() {
    return this.discoverySummary.startScbCountRefreshForAllMunicipalities();
  }
}
