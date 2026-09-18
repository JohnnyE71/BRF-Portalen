import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { BoardContactService } from './board-contact.service';
import { ListBoardContactReviewDto } from './dto/list-board-contact-review.dto';
import { BulkReviewActionDto } from './dto/bulk-review-action.dto';

/**
 * Central granskningskö för styrelse-/kontaktfynd över SAMTLIGA BRF:er
 * (BRF-016 §7-9) - motsvarigheten till document-discovery.controller.ts:s
 * `/document-candidates` för denna domän.
 *
 * BRF-051 DEL 3/7/11: /grouped (BRF-grupperad vy), /funnel (backend-räknade
 * summeringssiffror) och /bulk-verify+/bulk-reject (gruppåtgärder, samma
 * per-rad-validering som en enskild granskning - se
 * BoardContactService.bulkSetVerificationStatus) lades till utan att röra
 * den befintliga platta listan, som fortsatt används oförändrad av andra
 * vyer/filter.
 */
@Controller('board-contact-review')
export class BoardContactReviewController {
  constructor(private readonly service: BoardContactService) {}

  private toFilters(query: ListBoardContactReviewDto) {
    return {
      status: query.status,
      type: query.type,
      brfId: query.brfId,
      role: query.role,
      conflictOnly: query.conflictOnly === 'true',
      sourceDomain: query.sourceDomain,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
      recencyLevel: query.recencyLevel,
      includeHistorical: query.includeHistorical === 'true',
      contactClass: query.contactClass,
      municipality: query.municipality,
    };
  }

  @Get()
  list(@Query() query: ListBoardContactReviewDto) {
    return this.service.listAllForReview(this.toFilters(query));
  }

  @Get('grouped')
  listGrouped(@Query() query: ListBoardContactReviewDto) {
    return this.service.listGroupedForReview(this.toFilters(query));
  }

  @Get('funnel')
  funnel(@Query() query: ListBoardContactReviewDto) {
    return this.service.getReviewFunnel({
      brfId: query.brfId,
      municipality: query.municipality,
    });
  }

  @Post('bulk-verify')
  bulkVerify(@Body() dto: BulkReviewActionDto) {
    return this.service.bulkSetVerificationStatus(dto.items, 'VERIFIED');
  }

  @Post('bulk-reject')
  bulkReject(@Body() dto: BulkReviewActionDto) {
    return this.service.bulkSetVerificationStatus(
      dto.items,
      'REJECTED',
      dto.reason,
    );
  }
}
