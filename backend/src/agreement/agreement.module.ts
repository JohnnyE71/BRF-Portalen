import { Module } from '@nestjs/common';
import { BrfAgreementsController } from './brf-agreements.controller';
import { AgreementController } from './agreement.controller';
import { AgreementServiceController } from './agreement-service.controller';
import { AgreementsService } from './agreement.service';

@Module({
  controllers: [
    BrfAgreementsController,
    AgreementController,
    AgreementServiceController,
  ],
  providers: [AgreementsService],
  exports: [AgreementsService],
})
export class AgreementModule {}
