import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { PromotionReviewService } from './promotion-review.service';
import { CandidatePromotionService } from './candidate-promotion.service';
import {
  PromotionReviewQueueQueryDto,
  ReviewPromotionCandidateDto,
} from './dto/promotion-review.dto';

/**
 * BRF-081 DEL 7: granskningskö för PROMOTION (Candidate -> Brf) - samma
 * "read-only kö + explicit åtgärdsendpoint"-mönster som
 * `WebsiteReviewController` (BRF-069/072A). `review()` skapar/länkar
 * ALDRIG en `Brf` - se `PromotionReviewService.review()` och
 * CLAUDE.md DEL 14/15.
 *
 * BRF-082 DEL 6: den skarpa promotion-skrivvägen är MEDVETET separat från
 * `review()` ovan - `POST .../promote` kräver att `promotionReviewDecision`
 * REDAN är `APPROVE_FOR_PROMOTION` (satt via ett tidigare, separat anrop
 * till `review()`). Promotar HÖGST EN kandidat per anrop - INGEN
 * bulk/promote-all-endpoint (STOPPREGEL).
 */
@Controller('promotion-review')
export class PromotionReviewController {
  constructor(
    private readonly service: PromotionReviewService,
    private readonly promotion: CandidatePromotionService,
  ) {}

  @Get('queue')
  queue(@Query() query: PromotionReviewQueueQueryDto) {
    return this.service.list({
      municipality: query.municipality,
      policyResult: query.policyResult,
      scbResult: query.scbResult,
      activityStatus: query.activityStatus,
      source: query.source,
      reviewStatus: query.reviewStatus,
      search: query.search,
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 25,
    });
  }

  @Get('queue/counts')
  counts() {
    return this.service.getCounts();
  }

  @Post('candidates/:id/review')
  review(@Param('id') id: string, @Body() dto: ReviewPromotionCandidateDto) {
    return this.service.review(id, dto.decision, dto.reason, dto.userId);
  }

  /** BRF-082 DEL 17: read-only - visar exakt vad en skarp promotion skulle göra, 0 writes. */
  @Get('candidates/:id/promotion-preview')
  promotionPreview(@Param('id') id: string) {
    return this.promotion.dryRun(id);
  }

  /** BRF-082 DEL 6: skapar HÖGST EN Brf. Kräver promotionReviewDecision=APPROVE_FOR_PROMOTION (se DEL 3/7). */
  @Post('candidates/:id/promote')
  promote(@Param('id') id: string) {
    return this.promotion.promote(id);
  }
}
