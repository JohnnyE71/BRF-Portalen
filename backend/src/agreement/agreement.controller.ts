import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { AgreementsService } from './agreement.service';
import { UpdateAgreementDto } from './dto/update-agreement.dto';
import { TerminateAgreementDto } from './dto/terminate-agreement.dto';
import { CreateAgreementServiceDto } from './dto/create-agreement-service.dto';
import { CreatePriceRecordDto } from './dto/create-price-record.dto';

@Controller('agreements')
export class AgreementController {
  constructor(private readonly agreementService: AgreementsService) {}

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.agreementService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateAgreementDto) {
    return this.agreementService.update(id, dto);
  }

  @Post(':id/terminate')
  terminate(@Param('id') id: string, @Body() dto: TerminateAgreementDto) {
    return this.agreementService.terminate(id, dto);
  }

  @Post(':id/services')
  createService(
    @Param('id') id: string,
    @Body() dto: CreateAgreementServiceDto,
  ) {
    return this.agreementService.createService(id, dto);
  }

  @Post(':id/prices')
  addPrice(@Param('id') id: string, @Body() dto: CreatePriceRecordDto) {
    return this.agreementService.addPriceToAgreement(id, dto);
  }
}
