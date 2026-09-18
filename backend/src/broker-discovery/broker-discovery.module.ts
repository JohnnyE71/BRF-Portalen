import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { BrokerDiscoveryController } from './broker-discovery.controller';
import { BjurforsMunicipalityDiscoveryService } from './bjurfors-municipality-discovery.service';
import { LundinMunicipalityDiscoveryService } from './lundin-municipality-discovery.service';
import { BrokerMunicipalityInventoryService } from './broker-municipality-inventory.service';
import { BrokerSourceSettingsService } from './broker-source-settings.service';

/**
 * BRF-102: kommunbaserad mäklardiscovery.
 *
 * Modulen exporterar tjänsterna så att Deep Check (BRF-100/101) kan låta sitt
 * MÄKLARE-steg göra verkligt arbete utan att någon del av pipelinen behöver
 * dupliceras.
 */
@Module({
  imports: [PrismaModule, SafeFetchModule],
  controllers: [BrokerDiscoveryController],
  providers: [
    BjurforsMunicipalityDiscoveryService,
    LundinMunicipalityDiscoveryService,
    BrokerMunicipalityInventoryService,
    BrokerSourceSettingsService,
  ],
  exports: [
    BjurforsMunicipalityDiscoveryService,
    LundinMunicipalityDiscoveryService,
    BrokerMunicipalityInventoryService,
    BrokerSourceSettingsService,
  ],
})
export class BrokerDiscoveryModule {}
