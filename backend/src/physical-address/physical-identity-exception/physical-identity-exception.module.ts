import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PhysicalAddressModule } from '../physical-address.module';
import { PhysicalIdentityExceptionService } from './physical-identity-exception.service';
import { PhysicalIdentityExceptionController } from './physical-identity-exception.controller';

/**
 * BRF-129 — samma placeringsprincip som `designation-recovery/`
 * (se den modulens moduldoc): en egen undermapp under `physical-address/`,
 * inte direkt i `physical-address/` (dit `physical-address.service.spec.ts`
 * har ett strukturellt skrivfrihetstest) och inte under `lantmateriet/`.
 * Importerar `PhysicalAddressModule` för att återanvända den EXPORTERADE
 * `PhysicalIdentityPersistenceService` - ingen egen, parallell skrivväg.
 */
@Module({
  imports: [PrismaModule, PhysicalAddressModule],
  controllers: [PhysicalIdentityExceptionController],
  providers: [PhysicalIdentityExceptionService],
  exports: [PhysicalIdentityExceptionService],
})
export class PhysicalIdentityExceptionModule {}
