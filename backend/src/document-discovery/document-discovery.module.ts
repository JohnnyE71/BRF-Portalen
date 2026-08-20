import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { SafeFetchModule } from './safe-fetch/safe-fetch.module';
import { DiscoveryProvidersModule } from './providers/providers.module';
import { DocumentDiscoveryService } from './document-discovery.service';
import { DocumentDiscoveryController } from './document-discovery.controller';
import { BrfDocumentCandidatesController } from './brf-document-candidates.controller';
import { PdfIdentityInspector } from './providers/pdf-identity-inspector';

@Module({
  imports: [DocumentsModule, SafeFetchModule, DiscoveryProvidersModule],
  controllers: [DocumentDiscoveryController, BrfDocumentCandidatesController],
  providers: [DocumentDiscoveryService, PdfIdentityInspector],
  exports: [DocumentDiscoveryService],
})
export class DocumentDiscoveryModule {}
