import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { WebsiteReviewService } from './website-review.service';
import { WebsiteReviewQueueQueryDto } from './dto/website-review-queue-query.dto';
import { ApplyWebsiteCandidateDto } from './dto/apply-website-candidate.dto';
import { RejectWebsiteCandidateDto } from './dto/reject-website-candidate.dto';

/**
 * BRF-069: den nya, säkra sista länken mellan website discovery/candidate
 * och `Brf.website` - se website-review.service.ts. Byggd som ett eget,
 * fokuserat kapitel ovanpå den REDAN BEFINTLIGA `ExternalSourceCandidate`-
 * tabellen (samma modell `/external-sources/review` redan använder för
 * generell granskning) - ingen parallell datamodell.
 */
@Controller('website-review')
export class WebsiteReviewController {
  constructor(private readonly service: WebsiteReviewService) {}

  @Get('queue')
  listQueue(@Query() query: WebsiteReviewQueueQueryDto) {
    return this.service.listQueue(query);
  }

  // BRF-072A DEL 18: räknare för filterflikarna - läses av UI:t vid varje
  // sidladdning/refresh, kostar bara EN batchad fråga (se servicefilen).
  @Get('queue/counts')
  getQueueCounts() {
    return this.service.getQueueCounts();
  }

  @Get('candidates/:id')
  getDetail(@Param('id') id: string) {
    return this.service.getDetail(id);
  }

  /**
   * BRF-070 DEL 10: read-only - ändrar ALDRIG candidate-status eller
   * `Brf.website`. Ett explicit, mänskligt utlöst POST-anrop (inte GET)
   * eftersom det utlöser riktig nätverkstrafik (upp till 3 sidor), men
   * fortfarande ingen mutation av databasen.
   */
  @Post('candidates/:id/deep-rescore')
  deepRescore(@Param('id') id: string) {
    return this.service.deepRescoreCandidate(id);
  }

  @Post('candidates/:id/apply')
  apply(@Param('id') id: string, @Body() dto: ApplyWebsiteCandidateDto) {
    return this.service.applyCandidate(id, {
      userId: dto.userId,
      replace: dto.replace,
    });
  }

  @Post('candidates/:id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectWebsiteCandidateDto) {
    return this.service.rejectCandidate(id, {
      userId: dto.userId,
      reason: dto.reason,
    });
  }

  @Post('candidates/:id/keep-current')
  keepCurrent(@Param('id') id: string, @Body() dto: RejectWebsiteCandidateDto) {
    return this.service.keepCurrent(id, { userId: dto.userId });
  }

  // BRF-072A DEL 7/13: read-only preflight - INGEN write, kan anropas fritt.
  @Get('reconciliation/same-as-current/preview')
  previewSameAsCurrentReconciliation() {
    return this.service.previewSameAsCurrentReconciliation();
  }

  // BRF-072A DEL 9: EXPLICIT, mänskligt utlöst - körs ALDRIG automatiskt.
  @Post('reconciliation/same-as-current/apply')
  applySameAsCurrentReconciliation() {
    return this.service.reconcileSameAsCurrent();
  }

  @Get('reconciliation/directory/preview')
  previewDirectoryReconciliation() {
    return this.service.previewDirectoryReconciliation();
  }

  // BRF-072A DEL 14: EXPLICIT, mänskligt utlöst - körs ALDRIG automatiskt.
  @Post('reconciliation/directory/apply')
  applyDirectoryReconciliation() {
    return this.service.reconcileDirectory();
  }

  // BRF-072B DEL 8: read-only preflight för manuellt verifierade OFFICIAL_HOSTED_WEBSITE-fall.
  @Get('reconciliation/verified-hosted/preview')
  previewVerifiedHostedWebsiteReconciliation() {
    return this.service.previewVerifiedHostedWebsiteReconciliation();
  }

  // BRF-072B DEL 8: EXPLICIT, mänskligt utlöst - körs ALDRIG automatiskt.
  @Post('reconciliation/verified-hosted/apply')
  applyVerifiedHostedWebsiteReconciliation() {
    return this.service.reconcileVerifiedHostedWebsites();
  }
}
