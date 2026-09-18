import { Module } from '@nestjs/common';
import { WorkQueueController } from './work-queue.controller';
import { WorkQueueService } from './work-queue.service';
import { WorkQueueExecutorService } from './work-queue-executor.service';
import { BrfModule } from '../brf/brf.module';
import { DocumentDiscoveryModule } from '../document-discovery/document-discovery.module';
import { OcrModule } from '../ocr/ocr.module';
import { BoardExtractionModule } from '../board-extraction/board-extraction.module';
import { ExternalSourcesModule } from '../external-sources/external-sources.module';

@Module({
  imports: [
    BrfModule,
    DocumentDiscoveryModule,
    OcrModule,
    BoardExtractionModule,
    ExternalSourcesModule,
  ],
  controllers: [WorkQueueController],
  providers: [WorkQueueService, WorkQueueExecutorService],
})
export class WorkQueueModule {}
