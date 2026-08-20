import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { BoardContactService } from './board-contact.service';
import { AddBoardMemberDto } from './dto/add-board-member.dto';
import { AddBrfContactDto } from './dto/add-brf-contact.dto';

/**
 * Per-BRF-vy för styrelse & kontakt. "search" ("Sök styrelse & kontakt")
 * söker ENDAST i redan verifierade externa källor - separat från
 * BrfExternalSourcesController:s "discover" ("Sök efter nya källor").
 */
@Controller('brfs/:brfId/board-contact')
export class BrfBoardContactController {
  constructor(private readonly service: BoardContactService) {}

  @Post('search')
  runSearch(@Param('brfId') brfId: string) {
    return this.service.runSearch(brfId);
  }

  @Get('runs/latest')
  getLatestRun(@Param('brfId') brfId: string) {
    return this.service.getLatestRunForBrf(brfId);
  }

  @Get()
  list(@Param('brfId') brfId: string) {
    return this.service.listForBrf(brfId);
  }

  @Post('board-members')
  addBoardMember(
    @Param('brfId') brfId: string,
    @Body() dto: AddBoardMemberDto,
  ) {
    return this.service.addManualBoardMember(brfId, dto);
  }

  @Post('contacts')
  addContact(@Param('brfId') brfId: string, @Body() dto: AddBrfContactDto) {
    return this.service.addManualContact(brfId, dto);
  }
}
