import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { BoardContactService } from './board-contact.service';
import { BoardMemberSearchHintService } from './board-member-search-hint.service';
import { AddBoardMemberDto } from './dto/add-board-member.dto';
import { AddBrfContactDto } from './dto/add-brf-contact.dto';

/**
 * Per-BRF-vy för styrelse & kontakt. "search" ("Sök styrelse & kontakt")
 * söker ENDAST i redan verifierade externa källor - separat från
 * BrfExternalSourcesController:s "discover" ("Sök efter nya källor").
 */
@Controller('brfs/:brfId/board-contact')
export class BrfBoardContactController {
  constructor(
    private readonly service: BoardContactService,
    private readonly searchHint: BoardMemberSearchHintService,
  ) {}

  // BRF-142 STEG 10/11: read-only sökunderlag (VERIFIED fysisk adress, annars
  // kommun) för manuell personsökning - se BoardMemberSearchHintService.
  // Gör ALDRIG ett externt anrop, skriver ALDRIG.
  @Get('search-hint')
  getSearchHint(@Param('brfId') brfId: string) {
    return this.searchHint.getSearchHint(brfId);
  }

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

  // BRF-021C DEL 18: read-only jämförelse mot en tidigare importerad
  // årsredovisnings styrelse - skriver aldrig något, se
  // BoardContactService.compareToAnnualReport().
  @Get('compare-to-annual-report')
  compareToAnnualReport(
    @Param('brfId') brfId: string,
    @Query('reportingYear', new ParseIntPipe({ optional: true }))
    reportingYear?: number,
  ) {
    return this.service.compareToAnnualReport(brfId, reportingYear);
  }

  // BRF-049 DEL 7: read-only, samma grund som ovan - se
  // BoardContactService.compareCompositionToAnnualReport().
  @Get('composition-comparison')
  compareComposition(
    @Param('brfId') brfId: string,
    @Query('reportingYear', new ParseIntPipe({ optional: true }))
    reportingYear?: number,
  ) {
    return this.service.compareCompositionToAnnualReport(brfId, reportingYear);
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
