import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { AgreementsService } from './agreement.service';
import { CreateAgreementDto } from './dto/create-agreement.dto';

@Controller('brfs/:brfId/agreements')
export class BrfAgreementsController {
  constructor(private readonly agreementService: AgreementsService) {}

  @Get()
  list(@Param('brfId') brfId: string) {
    return this.agreementService.listForBrf(brfId);
  }

  @Post()
  create(@Param('brfId') brfId: string, @Body() dto: CreateAgreementDto) {
    return this.agreementService.create(brfId, dto);
  }
}
