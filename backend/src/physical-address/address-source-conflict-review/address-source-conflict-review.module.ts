import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AddressSourceConflictReviewService } from './address-source-conflict-review.service';
import { AddressSourceConflictReviewController } from './address-source-conflict-review.controller';

/**
 * BRF-145 — samma placeringsprincip som `physical-identity-review/`: en egen
 * undermapp under `physical-address/`. Behöver ENDAST `PrismaModule` -
 * `PrismaPhysicalAddressReader`/`buildAddressInputs`/`resolvePhysicalAddress`
 * importeras som vanliga TS-funktioner/klasser direkt från
 * `physical-address.service.ts`/`physical-address-resolver.ts` (ingen
 * NestJS DI-relation dit, ingen ny Lantmäteriet-anslutning).
 */
@Module({
  imports: [PrismaModule],
  controllers: [AddressSourceConflictReviewController],
  providers: [AddressSourceConflictReviewService],
  exports: [AddressSourceConflictReviewService],
})
export class AddressSourceConflictReviewModule {}
