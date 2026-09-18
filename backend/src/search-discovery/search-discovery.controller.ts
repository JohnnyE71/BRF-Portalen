import { Body, Controller, Post } from '@nestjs/common';
import { SearchDiscoveryService } from './search-discovery.service';
import {
  PreviewSearchDiscoveryDto,
  SearchCostEstimateDto,
  SearchDiscoveryBudgetEstimateDto,
} from './dto/search-discovery.dto';

/**
 * Central, sidoöverskridande batch-preview - samma mönster som
 * POST /document-candidates/preview (BRF-024C DEL 8). Ingen
 * automatisk körning: användaren väljer BRF:er explicit i frontend och
 * klickar "Sök webbplatser och årsredovisningar" (DEL 22).
 */
@Controller('search-discovery')
export class SearchDiscoveryController {
  constructor(
    private readonly searchDiscoveryService: SearchDiscoveryService,
  ) {}

  /** DEL 22: visas i bekräftelsedialogen INNAN själva sökningen körs. */
  @Post('budget-estimate')
  estimateBudget(@Body() dto: SearchDiscoveryBudgetEstimateDto) {
    return this.searchDiscoveryService.estimateSearchBudget(dto.brfIds);
  }

  @Post('preview')
  preview(@Body() dto: PreviewSearchDiscoveryDto) {
    return this.searchDiscoveryService.previewSearchDiscovery(dto.brfIds);
  }

  /** BRF-024E0 DEL 7/8: den obligatoriska preflight-kostnadsdialogens datakälla. */
  @Post('cost-estimate')
  estimateCost(@Body() dto: SearchCostEstimateDto) {
    return this.searchDiscoveryService.estimateSearchCost(
      dto.brfIds,
      dto.searchMethod,
      dto.queriesPerBrf,
    );
  }
}
