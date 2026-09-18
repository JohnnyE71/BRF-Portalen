import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PhysicalAddressModule } from '../physical-address.module';
import { PhysicalIdentityReverificationModule } from '../reverification/physical-identity-reverification.module';
import { RegisterUnitReverificationModule } from '../register-unit-reverification/register-unit-reverification.module';
import { PopulationRunService } from './population-run.service';

/**
 * BRF-134 — importerar BÅDA BRF-131/132s moduler för att injicera deras
 * REDAN EXPORTERADE tjänster ('PhysicalIdentityReverificationService'/
 * 'RegisterUnitReverificationService') oförändrade. Ingen ny reverification-
 * logik, ingen ny Lantmäteriet-anslutning - ren orkestrering.
 *
 * BRF-136: `PhysicalAddressModule` läggs till för `PhysicalIdentityPersistenceService`
 * - återanvänds READ-ONLY (`getStored()`) för review-aware eligibility-
 * kontrollen, exakt samma referenspunkt som BRF-133s egen stale-kontroll
 * redan använder. Ingen ny Lantmäteriet-anslutning tillkommer.
 */
@Module({
  imports: [
    PrismaModule,
    PhysicalAddressModule,
    PhysicalIdentityReverificationModule,
    RegisterUnitReverificationModule,
  ],
  providers: [PopulationRunService],
  exports: [PopulationRunService],
})
export class PopulationRunModule {}
