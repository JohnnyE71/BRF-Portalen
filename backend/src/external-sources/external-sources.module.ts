import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { PhysicalAddressModule } from '../physical-address/physical-address.module';
import { ExternalSourcesService } from './external-sources.service';
import { BrfExternalSourcesController } from './brf-external-sources.controller';
import { ExternalSourceCandidatesController } from './external-source-candidates.controller';
import { ExternalSourceCandidatesReviewController } from './external-source-candidates-review.controller';
import { BoardContactService } from './board-contact.service';
import { BoardMemberSearchHintService } from './board-member-search-hint.service';
import { BrfBoardContactController } from './brf-board-contact.controller';
import { BoardContactRecordsController } from './board-contact-records.controller';
import { BoardContactReviewController } from './board-contact-review.controller';
import { BoardPersonIdentityReviewService } from './board-person-identity-review.service';
import { BoardPersonIdentityReviewController } from './board-person-identity-review.controller';

@Module({
  // BRF-142: PhysicalAddressModule importerad för
  // BoardMemberSearchHintService (STEG 10/11) - återanvänder
  // PhysicalIdentityPersistenceService.getStored() rakt av, samma mönster
  // som brf.module.ts (BRF-141).
  imports: [SafeFetchModule, PhysicalAddressModule],
  controllers: [
    BrfExternalSourcesController,
    ExternalSourceCandidatesController,
    ExternalSourceCandidatesReviewController,
    BrfBoardContactController,
    BoardContactRecordsController,
    BoardContactReviewController,
    // BRF-145 (Board Person Identity Review) - granskningskö för BRF-144:s
    // REVIEW_REQUIRED-grupper, se board-person-identity-review.service.ts.
    BoardPersonIdentityReviewController,
  ],
  providers: [
    ExternalSourcesService,
    BoardContactService,
    BoardMemberSearchHintService,
    BoardPersonIdentityReviewService,
  ],
  exports: [
    ExternalSourcesService,
    BoardContactService,
    BoardPersonIdentityReviewService,
  ],
})
export class ExternalSourcesModule {}
