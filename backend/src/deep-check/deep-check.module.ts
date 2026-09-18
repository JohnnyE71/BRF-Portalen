import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { BolagsverketModule } from '../bolagsverket/bolagsverket.module';
import { BrfDiscoveryModule } from '../brf-discovery/brf-discovery.module';
import { DocumentDiscoveryModule } from '../document-discovery/document-discovery.module';
import { ExternalSourcesModule } from '../external-sources/external-sources.module';
import { DeepCheckService } from './deep-check.service';
import { DeepCheckCurrentStateService } from './current-state.service';
import { DeepCheckController } from './deep-check.controller';
import { DiscoveryProvidersModule } from '../document-discovery/providers/providers.module';
import { BrokerDiscoveryModule } from '../broker-discovery/broker-discovery.module';
import { SearchDiscoveryModule } from '../search-discovery/search-discovery.module';

/**
 * BRF-100: Deep Check är en ORKESTRERING - modulen importerar de moduler vars
 * tjänster den anropar och bygger ingen egen datainsamling.
 */
@Module({
  imports: [
    PrismaModule,
    BolagsverketModule,
    BrfDiscoveryModule,
    DocumentDiscoveryModule,
    ExternalSourcesModule,
    // BRF-101: webbplatssteget kör BrfWebsiteProvider direkt och behöver den
    // exporterad härifrån.
    DiscoveryProvidersModule,
    // BRF-102: mäklarsteget kör kommunbaserad Bjurfors-discovery pa riktigt.
    BrokerDiscoveryModule,
    // BRF-105: webbplats- och dokumentstegen orkestrerar den BEFINTLIGA
    // sökpipelinen (samma kodväg som enrichment-jobbet använder) i stället
    // för att bygga en egen discovery.
    SearchDiscoveryModule,
  ],
  controllers: [DeepCheckController],
  providers: [DeepCheckService, DeepCheckCurrentStateService],
  exports: [DeepCheckService, DeepCheckCurrentStateService],
})
export class DeepCheckModule {}
