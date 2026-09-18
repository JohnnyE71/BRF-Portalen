import { Controller, Get, Inject } from '@nestjs/common';
import { SEARCH_PROVIDER } from './search-provider.interface';
import type { SearchProvider } from './search-provider.interface';
import { SearchUsageService } from './search-usage.service';
import { loadSearchCostConfig } from './search-cost-config';
import { DEFAULT_QUERIES_PER_BRF } from './search-cost-estimate';
import { SEARCH_METHOD_LABELS } from './search-method';

/**
 * BRF-024E0 DEL 13: Inställningar-sidans "SearchProvider & API"-sektion.
 * Läser ENDAST `SearchProvider.name`/`isConfigured()` (redan säkra - se
 * search-provider.interface.ts:s egen kommentar) + den redan aggregerade
 * SearchProviderUsage-statistiken. `apiKey` finns INTE i något värde som
 * någonsin passerar genom denna controller (DEL 24) - frontend ser
 * uteslutande `configured: true/false`.
 */
@Controller('search-discovery')
export class SearchSettingsController {
  constructor(
    @Inject(SEARCH_PROVIDER) private readonly searchProvider: SearchProvider,
    private readonly searchUsageService: SearchUsageService,
  ) {}

  @Get('settings')
  async getSettings() {
    const costConfig = loadSearchCostConfig();
    const [monthly, byMunicipality, byProvider, byIntent] = await Promise.all([
      this.searchUsageService.getMonthlySummary(),
      this.searchUsageService.getByMunicipality(),
      this.searchUsageService.getByProvider(),
      // BRF-024E1 DEL 19/20: OFFICIAL_WEBSITE (Steg 2) vs
      // ANNUAL_REPORT_EXTERNAL (Steg 4) - null/ospecificerad grupp kvar
      // för äldre BRF-024E0-rader.
      this.searchUsageService.getByIntent(),
    ]);

    return {
      provider: this.searchProvider.name,
      providerLabel: SEARCH_METHOD_LABELS.BRAVE_API,
      configured: this.searchProvider.isConfigured(),
      defaultQueriesPerBrf: DEFAULT_QUERIES_PER_BRF,
      costPer1000RequestsSek: costConfig.costPer1000RequestsSek,
      monthlyCostWarningSek: costConfig.monthlyCostWarningSek,
      largeRunRequestThreshold: costConfig.largeRunRequestThreshold,
      largeRunCostWarningSek: costConfig.largeRunCostWarningSek,
      usage: {
        thisMonth: monthly.thisMonth,
        lastMonth: monthly.lastMonth,
        total: monthly.total,
        byMunicipality,
        byProvider,
        byIntent,
      },
    };
  }
}
