import { Body, Controller, Param, Patch, Post } from '@nestjs/common';
import { BoardContactService } from './board-contact.service';
import { UpdateBoardMemberDto } from './dto/update-board-member.dto';
import { UpdateBrfContactDto } from './dto/update-brf-contact.dto';
import { RejectBoardContactDto } from './dto/reject-board-contact.dto';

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
}
