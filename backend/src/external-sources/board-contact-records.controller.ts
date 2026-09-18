import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { BoardContactService } from './board-contact.service';
import { UpdateBoardMemberDto } from './dto/update-board-member.dto';
import { UpdateBrfContactDto } from './dto/update-brf-contact.dto';
import { RejectBoardContactDto } from './dto/reject-board-contact.dto';
import { AddBoardMemberManualContactDto } from './dto/add-board-member-manual-contact.dto';

/** Id-skopade gransknings-/redigeringsåtgärder för en enskild styrelsepost/kontaktuppgift. */
@Controller()
export class BoardContactRecordsController {
  constructor(private readonly service: BoardContactService) {}

  @Patch('board-members/:id')
  updateBoardMember(
    @Param('id') id: string,
    @Body() dto: UpdateBoardMemberDto,
  ) {
    return this.service.updateBoardMember(id, dto);
  }

  @Post('board-members/:id/verify')
  verifyBoardMember(@Param('id') id: string) {
    return this.service.setBoardMemberVerificationStatus(id, 'VERIFIED');
  }

  @Post('board-members/:id/reject')
  rejectBoardMember(
    @Param('id') id: string,
    @Body() dto: RejectBoardContactDto,
  ) {
    return this.service.setBoardMemberVerificationStatus(
      id,
      'REJECTED',
      undefined,
      dto.reason,
    );
  }

  @Post('board-members/:id/outdated')
  markBoardMemberOutdated(@Param('id') id: string) {
    return this.service.setBoardMemberVerificationStatus(id, 'OUTDATED');
  }

  // BRF-049 DEL 3: read-only - talar om ÅT UI:t om "Applicera"-knappen ska
  // visas (se DEL 6). Skriver ingenting.
  @Get('board-members/:id/apply-state')
  getBoardMemberApplyState(@Param('id') id: string) {
    return this.service.evaluateBoardMemberApply(id);
  }

  // BRF-049 DEL 3: DEN faktiska apply-skrivningen - frontend skickar bara
  // ett id, ALDRIG vilket namn/roll som ska skrivas (server omvärderar
  // eligibiliteten själv, se BoardContactService.applyBoardMember).
  @Post('board-members/:id/apply')
  applyBoardMember(@Param('id') id: string) {
    return this.service.applyBoardMember(id);
  }

  // BRF-142 STEG 12: "Lägg till kontaktuppgift" efter en manuell extern
  // personsökning - skild från den generiska Patch ovan eftersom denna
  // sparar VARFÖR/VARIFRÅN uppgiften kommer (källa/käll-URL/kommentar).
  // `registeredById` är `undefined` tills en riktig autentisering finns
  // (samma "ingen fejkad identitet"-princip som övriga reviewedById/
  // appliedById i systemet).
  @Post('board-members/:id/manual-contact')
  addManualContactToBoardMember(
    @Param('id') id: string,
    @Body() dto: AddBoardMemberManualContactDto,
  ) {
    return this.service.setBoardMemberManualContact(id, dto);
  }

  @Patch('brf-contacts/:id')
  updateContact(@Param('id') id: string, @Body() dto: UpdateBrfContactDto) {
    return this.service.updateContact(id, dto);
  }

  @Post('brf-contacts/:id/verify')
  verifyContact(@Param('id') id: string) {
    return this.service.setContactVerificationStatus(id, 'VERIFIED');
  }

  @Post('brf-contacts/:id/reject')
  rejectContact(@Param('id') id: string, @Body() dto: RejectBoardContactDto) {
    return this.service.setContactVerificationStatus(
      id,
      'REJECTED',
      undefined,
      dto.reason,
    );
  }

  @Post('brf-contacts/:id/outdated')
  markContactOutdated(@Param('id') id: string) {
    return this.service.setContactVerificationStatus(id, 'OUTDATED');
  }

  // BRF-049 DEL 4: se motsvarande board-members-endpoints ovan.
  @Get('brf-contacts/:id/apply-state')
  getContactApplyState(@Param('id') id: string) {
    return this.service.evaluateContactApply(id);
  }

  @Post('brf-contacts/:id/apply')
  applyContact(@Param('id') id: string) {
    return this.service.applyContact(id);
  }
}
