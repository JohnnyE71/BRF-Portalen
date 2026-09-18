import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PhysicalAddressModule } from '../physical-address.module';
import { PhysicalIdentityExceptionModule } from '../physical-identity-exception/physical-identity-exception.module';
import { PhysicalIdentityReviewModule } from '../physical-identity-review/physical-identity-review.module';
import { RegisterUnitReverificationService } from './register-unit-reverification.service';

/**
 * BRF-132 — syskonmodul till `../reverification/physical-identity-reverification.module.ts`
 * (BRF-131). Samma placeringsprincip (egen undermapp under `physical-address/`,
 * undviker de strukturella skrivfrihetstesterna). Importerar
 * `PhysicalAddressModule` (för `PhysicalIdentityPersistenceService` OCH den nu
 * exporterade `LANTMATERIET_PROPERTY_LOOKUP`-token) och
 * `PhysicalIdentityExceptionModule` (samma återanvända `isOpen`-beräkning som
 * BRF-131).
 */
@Module({
  imports: [
    PrismaModule,
    PhysicalAddressModule,
    PhysicalIdentityExceptionModule,
    PhysicalIdentityReviewModule,
  ],
  providers: [RegisterUnitReverificationService],
  exports: [RegisterUnitReverificationService],
})
export class RegisterUnitReverificationModule {}
