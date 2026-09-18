import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { DocumentsModule } from '../documents/documents.module';
import { SafeFetchModule } from '../document-discovery/safe-fetch/safe-fetch.module';
import { DocumentInboxController } from './document-inbox.controller';
import { DocumentInboxService } from './document-inbox.service';

/**
 * BRF-113/113A: Dokumentinkorgen. Läser DocumentCandidate, skriver Document
 * ENBART via DocumentsModule:s kanoniska pipeline. Ingen egen crawler.
 * SafeFetchModule används UTESLUTANDE för att hämta en kandidats redan
 * lagrade URL när fetchStatus är ALLOWED (BRF-113A §9) - aldrig en URL som
 * kommer från klienten.
 */
@Module({
  imports: [PrismaModule, DocumentsModule, SafeFetchModule],
  controllers: [DocumentInboxController],
  providers: [DocumentInboxService],
  exports: [DocumentInboxService],
})
export class DocumentInboxModule {}
