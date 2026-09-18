import { Body, Controller, Post } from '@nestjs/common';
import { SearchDiscoveryPipelineService } from './search-discovery-pipeline.service';
import {
  CombinedBatchCostEstimateDto,
  PipelineExternalDocumentSearchDto,
  PipelineWebsiteStageDto,
} from './dto/search-discovery-pipeline.dto';

/**
 * BRF-024E1: den nya, källprioriterade pipelinen - fyra separata,
 * uttryckligen anropade steg (aldrig auto-kedjade, DEL 9/12/23). Frontend
 * MÅSTE anropa `website-cost-estimate` och visa bekräftelsedialogen INNAN
 * `website-and-crawl` (DEL 7), och likaså `external-document-cost-estimate`
 * INNAN `external-document-search` (DEL 11) - servern tvingar INTE fram
 * detta (samma "servern litar aldrig blint, men UI:t äger flödet"-princip
 * som redan gäller för BRF-024D:s befintliga budget-estimate/preview-par).
 */
@Controller('search-discovery/pipeline')
export class SearchDiscoveryPipelineController {
  constructor(
    private readonly pipelineService: SearchDiscoveryPipelineService,
  ) {}

  /** DEL 10: Steg 1/2-kostnadsgaten. */
  @Post('website-cost-estimate')
  estimateWebsiteCost(@Body() dto: PipelineWebsiteStageDto) {
    return this.pipelineService.estimateWebsiteSearchCost(dto.brfIds);
  }

  /** Steg 2 (Brave, högst 1 query/BRF) + Steg 3 (lokal crawl, 0 Brave-anrop). */
  @Post('website-and-crawl')
  runWebsiteAndCrawl(@Body() dto: PipelineWebsiteStageDto) {
    return this.pipelineService.runWebsiteAndLocalCrawlStage(dto.brfIds);
  }

  /** DEL 11: Steg 4-kostnadsgaten - `brfIds` är redan den exakta listan från Steg 1+3:s resultat. */
  @Post('external-document-cost-estimate')
  estimateExternalDocumentCost(@Body() dto: PipelineExternalDocumentSearchDto) {
    return this.pipelineService.estimateExternalDocumentSearchCost(
      dto.brfIds,
      dto.queriesPerBrf,
    );
  }

  /** Steg 4 (Brave, endast vid behov) - med genuin per-query early-stop. */
  @Post('external-document-search')
  runExternalDocumentSearch(@Body() dto: PipelineExternalDocumentSearchDto) {
    return this.pipelineService.runExternalDocumentSearchStage(
      dto.brfIds,
      dto.queriesPerBrf,
    );
  }

  /** BRF-026B: kostnadsgaten för "Kompletterande källor" (HSB/Riksbyggen + mäklarsajter). */
  @Post('supplementary-source-cost-estimate')
  estimateSupplementarySourceCost(@Body() dto: PipelineWebsiteStageDto) {
    return this.pipelineService.estimateSupplementarySourceCost(dto.brfIds);
  }

  /** BRF-026B: kör "Kompletterande källor" - eget, separat budgeterat steg (se search-discovery-pipeline.service.ts). */
  @Post('supplementary-source-search')
  runSupplementarySourceSearch(@Body() dto: PipelineWebsiteStageDto) {
    return this.pipelineService.runSupplementarySourceSearch(dto.brfIds);
  }

  /** BRF-030 DEL 1: kombinerad preflight för en hel planerad batchkörning - se service. */
  @Post('combined-batch-cost-estimate')
  estimateCombinedBatchCost(@Body() dto: CombinedBatchCostEstimateDto) {
    return this.pipelineService.estimateCombinedBatchCost(
      dto.brfIds,
      dto.budgetSek,
    );
  }
}
