import { Module } from '@nestjs/common';
import { BoardExtractionService } from './board-extraction.service';
import { BoardObservationService } from './board-observation.service';
import { BoardReviewController } from './board-review.controller';
import { BoardExtractionController } from './board-extraction.controller';

@Module({
  controllers: [BoardExtractionController, BoardReviewController],
  providers: [BoardExtractionService, BoardObservationService],
  exports: [BoardExtractionService, BoardObservationService],
})
export class BoardExtractionModule {}
