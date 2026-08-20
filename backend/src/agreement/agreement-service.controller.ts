import { Body, Controller, Param, Patch, Post } from '@nestjs/common';
import { AgreementsService } from './agreement.service';
import { UpdateAgreementServiceDto } from './dto/update-agreement-service.dto';
import { CreatePriceRecordDto } from './dto/create-price-record.dto';

@Controller('agreement-services')
export class AgreementServiceController {
  constructor(private readonly agreementService: AgreementsService) {}

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateAgreementServiceDto) {
    return this.agreementService.updateService(id, dto);
  }

  @Post(':id/prices')
  addPrice(@Param('id') id: string, @Body() dto: CreatePriceRecordDto) {
    return this.agreementService.addPriceToService(id, dto);
  }
}
