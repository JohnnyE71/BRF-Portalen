import { Module } from '@nestjs/common';
import { TvBroadbandExtractionService } from './tv-broadband-extraction.service';
import { TvBroadbandExtractionController } from './tv-broadband-extraction.controller';
import { AgreementModule } from '../agreement/agreement.module';
import { SupplierModule } from '../supplier/supplier.module';

@Module({
  imports: [AgreementModule, SupplierModule],
  controllers: [TvBroadbandExtractionController],
  providers: [TvBroadbandExtractionService],
  exports: [TvBroadbandExtractionService],
})
export class TvBroadbandExtractionModule {}
