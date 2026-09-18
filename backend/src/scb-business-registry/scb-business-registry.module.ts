import { Module } from '@nestjs/common';
import {
  SCB_BUSINESS_REGISTRY_CONFIG,
  ScbBusinessRegistryConfig,
  loadScbBusinessRegistryConfig,
} from './config/scb-business-registry-config';
import { ScbBusinessRegistryClient } from './scb-business-registry-client';
import { SCB_BUSINESS_REGISTRY_CLIENT } from './scb-business-registry-client.token';
import { ScbBusinessRegistryPopulationProvider } from './population/scb-business-registry-population.provider';

/**
 * BRF-023B: gör `ScbBusinessRegistryClient` (BRF-023A) DI-tillgänglig -
 * samma nullable-config-mönster som `BolagsverketModule`
 * (`BOLAGSVERKET_CONFIG`/`BOLAGSVERKET_CLIENT`). `null` betyder
 * "certifikat/lösenord saknas i miljön" - konsumerande kod (t.ex.
 * `ScbPopulationDiscoveryService`) ansvarar för ett tydligt fel per anrop
 * istället för att krascha hela appen vid uppstart.
 */
@Module({
  providers: [
    {
      provide: SCB_BUSINESS_REGISTRY_CONFIG,
      useFactory: (): ScbBusinessRegistryConfig | null =>
        loadScbBusinessRegistryConfig(),
    },
    {
      provide: SCB_BUSINESS_REGISTRY_CLIENT,
      useFactory: (config: ScbBusinessRegistryConfig | null) =>
        config ? new ScbBusinessRegistryClient(config) : null,
      inject: [SCB_BUSINESS_REGISTRY_CONFIG],
    },
    {
      provide: ScbBusinessRegistryPopulationProvider,
      useFactory: (client: ScbBusinessRegistryClient | null) =>
        client ? new ScbBusinessRegistryPopulationProvider(client) : null,
      inject: [SCB_BUSINESS_REGISTRY_CLIENT],
    },
  ],
  exports: [
    SCB_BUSINESS_REGISTRY_CONFIG,
    SCB_BUSINESS_REGISTRY_CLIENT,
    ScbBusinessRegistryPopulationProvider,
  ],
})
export class ScbBusinessRegistryModule {}
