import { Module } from '@nestjs/common';
import { BrfResetController } from './brf-reset.controller';
import { BrfResetPlanService } from './brf-reset-plan.service';
import { BrfResetService } from './brf-reset.service';

/**
 * BRF-104 - Single-BRF Reset & Fresh Import Test Harness.
 *
 * StorageProvider kommer från den globala StorageModule; PrismaService är
 * likaså globalt tillgänglig - modulen behöver därför inga egna imports.
 */
@Module({
  controllers: [BrfResetController],
  providers: [BrfResetPlanService, BrfResetService],
  exports: [BrfResetPlanService, BrfResetService],
})
export class BrfResetModule {}
