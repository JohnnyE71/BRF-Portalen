import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PhysicalAddressModule } from '../physical-address.module';
import { PhysicalIdentityExceptionModule } from '../physical-identity-exception/physical-identity-exception.module';
import { PhysicalIdentityReviewModule } from '../physical-identity-review/physical-identity-review.module';
import { PhysicalIdentityReverificationService } from './physical-identity-reverification.service';

/**
 * BRF-131 — samma placeringsprincip som `designation-recovery/` och
 * `physical-identity-exception/`: en egen undermapp under `physical-address/`
 * (undviker `physical-address.service.spec.ts`s och
 * `lantmateriet-capability-probe.spec.ts`s strukturella skrivfrihetstester).
 * Importerar `PhysicalIdentityExceptionModule` för att återanvända dess
 * REDAN TESTADE `isOpen`-beräkning (STEG 13 - "ett öppet BRF-129-undantag
 * ska aldrig felaktigt betraktas som en säker enrichment-target") i stället
 * för att bygga en egen, parallell öppenhetsberäkning.
 */
@Module({
  imports: [
    PrismaModule,
    PhysicalAddressModule,
    PhysicalIdentityExceptionModule,
    PhysicalIdentityReviewModule,
  ],
  providers: [PhysicalIdentityReverificationService],
  exports: [PhysicalIdentityReverificationService],
})
export class PhysicalIdentityReverificationModule {}
