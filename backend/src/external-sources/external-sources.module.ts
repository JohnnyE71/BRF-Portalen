import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { ExternalSourcesService } from './external-sources.service';
import { BrfExternalSourcesController } from './brf-external-sources.controller';
import { ExternalSourceCandidatesController } from './external-source-candidates.controller';
import { ExternalSourceCandidatesReviewController } from './external-source-candidates-review.controller';
import { BoardContactService } from './board-contact.service';
import { BrfBoardContactController } from './brf-board-contact.controller';
import { BoardContactRecordsController } from './board-contact-records.controller';
import { BoardContactReviewController } from './board-contact-review.controller';

@Module({
  imports: [SafeFetchModule],
  controllers: [
    BrfExternalSourcesController,
    ExternalSourceCandidatesController,
    ExternalSourceCandidatesReviewController,
    BrfBoardContactController,
    BoardContactRecordsController,
    BoardContactReviewController,
  ],
  providers: [ExternalSourcesService, BoardContactService],
  exports: [ExternalSourcesService, BoardContactService],
})
export class ExternalSourcesModule {}
