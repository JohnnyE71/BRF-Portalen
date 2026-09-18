import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { ExternalSourcesModule } from '../external-sources/external-sources.module';
import { DocumentDiscoveryModule } from '../document-discovery/document-discovery.module';
import { DiscoveryProvidersModule } from '../document-discovery/providers/providers.module';
import { DisabledSearchProvider } from './providers/disabled-search.provider';
import { BraveSearchProvider } from './providers/brave-search.provider';
import {
  loadSearchProviderConfig,
  SearchProviderConfig,
} from './config/search-provider-config';
import { SEARCH_PROVIDER, SearchProvider } from './search-provider.interface';
import { SearchIdentityChecker } from './search-identity';
import { SearchDiscoveryService } from './search-discovery.service';
import { SearchDiscoveryPipelineService } from './search-discovery-pipeline.service';
import { SearchUsageService } from './search-usage.service';
import { SearchDiscoveryController } from './search-discovery.controller';
import { SearchDiscoveryPipelineController } from './search-discovery-pipeline.controller';
import { BrfSearchDiscoveryController } from './brf-search-discovery.controller';
import { SearchSettingsController } from './search-settings.controller';
import { DocumentDiscoverySettingsController } from './document-discovery-settings.controller';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';
import { DocumentCoverageController } from './document-coverage.controller';
import { DocumentCoverageService } from './document-coverage.service';
import { SearchExecutionCacheService } from './search-execution-cache.service';
import { WebsiteCandidateRescoringService } from './website-candidate-rescoring.service';
import { WebsiteReviewService } from './website-review.service';
import { WebsiteReviewController } from './website-review.controller';
import { WebsiteDeepRescoreService } from './website-deep-rescore';

export const SEARCH_PROVIDER_CONFIG = 'SEARCH_PROVIDER_CONFIG';

/**
 * BRF-024D DEL 6/7: samma nullable-config-registrymönster som
 * ScbBusinessRegistryModule/BolagsverketModule - `loadSearchProviderConfig()`
 * returnerar `null` när ingen riktig provider är konfigurerad, och
 * `SEARCH_PROVIDER`-token faller då tillbaka till `DisabledSearchProvider`
 * istället för att krascha applikationsstarten. Ingen påhittad betald
 * provider registreras här (BRF-024D DEL 7/STOPPVILLKOR) - att lägga till en
 * riktig provider senare kräver bara en ny gren i `useFactory` nedan, ingen
 * ändring av konsumenter (SearchDiscoveryService känner bara till
 * `SearchProvider`-kontraktet).
 */
@Module({
  imports: [
    SafeFetchModule,
    ExternalSourcesModule,
    DocumentDiscoveryModule,
    DiscoveryProvidersModule,
  ],
  controllers: [
    SearchDiscoveryController,
    SearchDiscoveryPipelineController,
    BrfSearchDiscoveryController,
    SearchSettingsController,
    DocumentDiscoverySettingsController,
    DocumentCoverageController,
    WebsiteReviewController,
  ],
  providers: [
    DisabledSearchProvider,
    PdfIdentityInspector,
    SearchIdentityChecker,
    SearchUsageService,
    {
      provide: SEARCH_PROVIDER_CONFIG,
      useFactory: (): SearchProviderConfig | null => loadSearchProviderConfig(),
    },
    {
      provide: SEARCH_PROVIDER,
      useFactory: (
        config: SearchProviderConfig | null,
        disabled: DisabledSearchProvider,
      ): SearchProvider => {
        if (!config) return disabled;
        // BRF-024E: den första riktiga providergrenen. En namngiven men
        // oimplementerad provider ska ALDRIG tyst falla tillbaka till
        // disabled (skulle dölja en felkonfiguration) - den flaggas istället
        // tydligt här.
        if (config.providerName === 'brave') {
          return new BraveSearchProvider(config);
        }
        throw new Error(
          `SEARCH_PROVIDER="${config.providerName}" är konfigurerad men ingen sådan SearchProvider-implementation finns (BRF-024D/024E: endast "brave" stöds). ` +
            'Sätt SEARCH_PROVIDER=disabled (eller ta bort variabeln) för att köra utan sökintegration.',
        );
      },
      inject: [SEARCH_PROVIDER_CONFIG, DisabledSearchProvider],
    },
    SearchDiscoveryService,
    SearchDiscoveryPipelineService,
    DocumentDiscoverySettingsService,
    DocumentCoverageService,
    SearchExecutionCacheService,
    WebsiteCandidateRescoringService,
    WebsiteDeepRescoreService,
    WebsiteReviewService,
  ],
  exports: [
    SEARCH_PROVIDER,
    SEARCH_PROVIDER_CONFIG,
    SearchDiscoveryService,
    SearchDiscoveryPipelineService,
    DocumentDiscoverySettingsService,
    DocumentCoverageService,
    SearchExecutionCacheService,
    WebsiteCandidateRescoringService,
    WebsiteDeepRescoreService,
    WebsiteReviewService,
  ],
})
export class SearchDiscoveryModule {}
