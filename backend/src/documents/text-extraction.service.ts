import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../storage/storage-provider.interface';
import type { StorageProvider } from '../storage/storage-provider.interface';
import { extractPdfText } from './pdf/pdf-text-extractor';
import { classifyTextLayerQuality } from './pdf/pdf-text-quality';

/**
 * Kör textextraktion för ett dokument och lagrar resultatet idempotent:
 * en ny körning ersätter (upsert) befintlig text per sida istället för att
 * skapa dubbletter, och städar bort sidor som inte längre har extraherbar
 * text. Original-PDF:en läses bara (read-only) - påverkas aldrig.
 */
@Injectable()
export class TextExtractionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  async extractAndStore(documentId: string) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException(
        `Dokument med id ${documentId} hittades inte.`,
      );
    }

    try {
      const buffer = await this.storage.read(document.storagePath);
      const result = await extractPdfText(buffer);
      const nonEmptyPages = result.pages.filter((p) => p.text.length > 0);
      const nonEmptyPageNumbers = nonEmptyPages.map((p) => p.pageNumber);

      if (nonEmptyPageNumbers.length > 0) {
        await this.prisma.documentText.deleteMany({
          where: { documentId, pageNumber: { notIn: nonEmptyPageNumbers } },
        });
      } else {
        // Ingen sida hade extraherbar text - ta bort ev. kvarvarande text från
        // en tidigare körning istället för att låtsas att inget behöver städas.
        await this.prisma.documentText.deleteMany({ where: { documentId } });
      }

      for (const page of nonEmptyPages) {
        await this.prisma.documentText.upsert({
          where: {
            documentId_pageNumber: { documentId, pageNumber: page.pageNumber },
          },
          create: {
            documentId,
            pageNumber: page.pageNumber,
            rawText: page.text,
            extractionMethod: 'PDF_TEXT_LAYER',
          },
          update: {
            rawText: page.text,
            extractionMethod: 'PDF_TEXT_LAYER',
            extractedAt: new Date(),
          },
        });
      }

      // BRF-024F DEL 8/9: en konservativ, flersignal-kvalitetsbedömning -
      // ersätter den tidigare "någon sida hade > 0 tecken"-regeln. Endast
      // TEXT_LAYER_GOOD räknas som en användbar textextraktion; övriga två
      // utfall (IMAGE_ONLY_OR_SCANNED/TEXT_LAYER_INSUFFICIENT) betyder båda
      // "OCR krävs" - se pdf-text-quality.ts för varför de ändå hålls isär.
      const quality = classifyTextLayerQuality(result.pages);
      return this.prisma.document.update({
        where: { id: documentId },
        data: {
          pageCount: result.pageCount,
          status:
            quality === 'TEXT_LAYER_GOOD' ? 'TEXT_EXTRACTED' : 'OCR_REQUIRED',
        },
      });
    } catch {
      return this.prisma.document.update({
        where: { id: documentId },
        data: { status: 'EXTRACTION_FAILED' },
      });
    }
  }
}
