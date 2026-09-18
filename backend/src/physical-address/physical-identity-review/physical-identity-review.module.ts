import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PhysicalAddressModule } from '../physical-address.module';
import { PhysicalIdentityReviewService } from './physical-identity-review.service';
import { PhysicalIdentityReviewController } from './physical-identity-review.controller';

/**
 * BRF-133 — samma placeringsprincip som `reverification/`, `register-unit-reverification/`,
 * `physical-identity-exception/`: en egen undermapp under `physical-address/`.
 * Importerar `PhysicalAddressModule` för `PhysicalIdentityPersistenceService`
 * (canonical persistence, återanvänd oförändrat för APPROVE_PROPOSED).
 */
@Module({
  imports: [PrismaModule, PhysicalAddressModule],
  controllers: [PhysicalIdentityReviewController],
  providers: [PhysicalIdentityReviewService],
  exports: [PhysicalIdentityReviewService],
})
export class PhysicalIdentityReviewModule {}
