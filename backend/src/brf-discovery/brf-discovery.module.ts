import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { BolagsverketModule } from '../bolagsverket/bolagsverket.module';
import { ScbBusinessRegistryModule } from '../scb-business-registry/scb-business-registry.module';
import { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';
import { BrfCandidateService } from './brf-candidate.service';
import { BrfPopulationDiscoveryService } from './brf-population-discovery.service';
import { BrfPopulationDiscoveryController } from './brf-population-discovery.controller';
import { ScbPopulationDiscoveryService } from './scb-population-discovery.service';
import { ScbPopulationDiscoveryController } from './scb-population-discovery.controller';
import { ScbCoverageService } from './scb-coverage.service';
import { ScbCoverageController } from './scb-coverage.controller';
import { ScbDiscrepancyService } from './scb-discrepancy.service';
import { ScbContactPreviewService } from './scb-contact-preview.service';
import { ScbContactImportService } from './scb-contact-import.service';
import { ScbContactPreviewController } from './scb-contact-preview.controller';
import { BrfCandidatesController } from './brf-candidates.controller';
import { BolagsverketCandidateVerificationService } from './verification/bolagsverket-candidate-verification.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { DiscoveryScopeAuthorizationController } from './discovery-scope-authorization.controller';
import { PromotionReviewService } from './promotion-review.service';
import { CandidatePromotionService } from './candidate-promotion.service';
import { PromotionReviewController } from './promotion-review.controller';

// BRF-019E: importerar BolagsverketModule för att återanvända
// BOLAGSVERKET_CLIENT/BOLAGSVERKET_CONFIG (samma OAuth-cache/rate limiter
// som resten av Bolagsverket-integrationen) i verifieringslagret mellan
// ExistingBrfMatcher och BrfCandidate-skapande.
//
// BRF-023B: importerar ScbBusinessRegistryModule för att göra
// `ScbBusinessRegistryPopulationProvider` (kan vara `null` - se modulens
// egen kommentar) DI-tillgänglig för `ScbPopulationDiscoveryService`. Rör
// INTE `SvenskBrfPopulationProvider`/`BrfPopulationDiscoveryService`, som
// förblir helt oförändrade (se ScbPopulationDiscoveryServices klasskommentar).
@Module({
  imports: [SafeFetchModule, BolagsverketModule, ScbBusinessRegistryModule],
  controllers: [
    BrfPopulationDiscoveryController,
    ScbPopulationDiscoveryController,
    ScbCoverageController,
    ScbContactPreviewController,
    BrfCandidatesController,
    DiscoveryScopeAuthorizationController,
    PromotionReviewController,
  ],
  providers: [
    SvenskBrfPopulationProvider,
    BrfCandidateService,
    BrfPopulationDiscoveryService,
    ScbPopulationDiscoveryService,
    ScbCoverageService,
    ScbDiscrepancyService,
    ScbContactPreviewService,
    ScbContactImportService,
    BolagsverketCandidateVerificationService,
    DiscoveryScopeAuthorizationService,
    PromotionReviewService,
    CandidatePromotionService,
  ],
  exports: [
    BrfCandidateService,
    BrfPopulationDiscoveryService,
    ScbPopulationDiscoveryService,
    ScbCoverageService,
    ScbDiscrepancyService,
    ScbContactPreviewService,
    ScbContactImportService,
    BolagsverketCandidateVerificationService,
    DiscoveryScopeAuthorizationService,
    PromotionReviewService,
  ],
})
export class BrfDiscoveryModule {}
