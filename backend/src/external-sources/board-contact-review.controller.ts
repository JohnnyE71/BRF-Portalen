import { Controller, Get, Query } from '@nestjs/common';
import { BoardContactService } from './board-contact.service';
import { ListBoardContactReviewDto } from './dto/list-board-contact-review.dto';

/**
 * Central granskningskö för styrelse-/kontaktfynd över SAMTLIGA BRF:er
 * (BRF-016 §7-9) - motsvarigheten till document-discovery.controller.ts:s
 * `/document-candidates` för denna domän.
 */
@Controller('board-contact-review')
export class BoardContactReviewController {
  constructor(private readonly service: BoardContactService) {}

  @Get()
  list(@Query() query: ListBoardContactReviewDto) {
    return this.service.listAllForReview({
      status: query.status,
      type: query.type,
      brfId: query.brfId,
      role: query.role,
      conflictOnly: query.conflictOnly === 'true',
      sourceDomain: query.sourceDomain,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
    });
  }
}
