import { Controller, Get, Post } from '@nestjs/common';
import { BolagsverketBulkCheckService } from './bolagsverket-bulk-check.service';
import { BolagsverketReviewQueueService } from './bolagsverket-review-queue.service';

/**
 * Registeromfattande endpoints (INTE knutna till en enskild BRF, till
 * skillnad från `brfs/:brfId/bolagsverket/*`). READ-ONLY vad gäller BRF-data
 * i samtliga tre - se BolagsverketBulkCheckService/BolagsverketReviewQueueService.
 */
@Controller('bolagsverket')
export class BolagsverketBulkCheckController {
  constructor(
    private readonly bulkCheckService: BolagsverketBulkCheckService,
    private readonly reviewQueueService: BolagsverketReviewQueueService,
  ) {}

  /** Startar en masskontroll i bakgrunden. Ingen apply sker - se BolagsverketBulkCheckService. */
  @Post('bulk-check')
  start() {
    return this.bulkCheckService.start();
  }

  @Get('bulk-check/latest')
  latest() {
    return this.bulkCheckService.getLatest();
  }

  /** Fullständig registeröversikt (BRF/senast kontrollerad/resultat/avvikelser), inkl. aldrig kontrollerade. */
  @Get('check-status')
  checkStatus() {
    return this.reviewQueueService.listAllWithCheckStatus();
  }

  /** Endast BRF:er som behöver granskas. */
  @Get('review-queue')
  reviewQueue() {
    return this.reviewQueueService.listNeedsReview();
  }
}
