import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { BolagsverketModule } from '../bolagsverket/bolagsverket.module';
import { SvenskBrfPopulationProvider } from './providers/svenskbrf-population.provider';
import { BrfCandidateService } from './brf-candidate.service';
import { BrfPopulationDiscoveryService } from './brf-population-discovery.service';
import { BrfPopulationDiscoveryController } from './brf-population-discovery.controller';
import { BrfCandidatesController } from './brf-candidates.controller';
import { BolagsverketCandidateVerificationService } from './verification/bolagsverket-candidate-verification.service';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import { DiscoveryScopeAuthorizationController } from './discovery-scope-authorization.controller';

// BRF-019E: importerar BolagsverketModule för att återanvända
// BOLAGSVERKET_CLIENT/BOLAGSVERKET_CONFIG (samma OAuth-cache/rate limiter
// som resten av Bolagsverket-integrationen) i verifieringslagret mellan
// ExistingBrfMatcher och BrfCandidate-skapande.
@Module({
  imports: [SafeFetchModule, BolagsverketModule],
  controllers: [
    BrfPopulationDiscoveryController,
    BrfCandidatesController,
    DiscoveryScopeAuthorizationController,
  ],
  providers: [
    SvenskBrfPopulationProvider,
    BrfCandidateService,
    BrfPopulationDiscoveryService,
    BolagsverketCandidateVerificationService,
    DiscoveryScopeAuthorizationService,
  ],
  exports: [
    BrfCandidateService,
    BrfPopulationDiscoveryService,
    BolagsverketCandidateVerificationService,
    DiscoveryScopeAuthorizationService,
  ],
})
export class BrfDiscoveryModule {}
