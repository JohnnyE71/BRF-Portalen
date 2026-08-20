import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { BrfDocumentsController } from './brf-documents.controller';
import { DocumentsService } from './documents.service';
import { TextExtractionService } from './text-extraction.service';

@Module({
  controllers: [DocumentsController, BrfDocumentsController],
  providers: [DocumentsService, TextExtractionService],
  exports: [DocumentsService, TextExtractionService],
})
export class DocumentsModule {}
