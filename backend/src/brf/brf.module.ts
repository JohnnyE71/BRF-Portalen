import { Module } from '@nestjs/common';
import { BrfController } from './brf.controller';
import { BrfService } from './brf.service';
import { BrfCompletenessService } from './brf-completeness.service';
import { BrfActivityMetricsService } from './brf-activity-metrics.service';
import { BrfRegisterDataService } from './brf-register-data.service';
import { PhysicalAddressModule } from '../physical-address/physical-address.module';

@Module({
  imports: [PhysicalAddressModule],
  controllers: [BrfController],
  providers: [
    BrfService,
    BrfCompletenessService,
    BrfActivityMetricsService,
    BrfRegisterDataService,
  ],
  exports: [BrfCompletenessService, BrfActivityMetricsService],
})
export class BrfModule {}
