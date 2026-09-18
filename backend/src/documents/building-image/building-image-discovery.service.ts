import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../../storage/storage-provider.interface';
import { extractEmbeddedImages } from './pdf-image-extractor';
import {
  computePixelStats,
  classifyBuildingImageCandidate,
  type BuildingImageClassification,
} from './building-image-classifier';
import { encodeRgbToPng } from './rgb-to-png';
import { createBuildingImageSource } from './building-image-source';

/**
 * BRF-140 - motsvarande "run" som `BoardObservationService.runForDocument()`
 * för styrelseobservationer: extraherar bildkandidater ur ETT redan
 * importerat dokument, klassificerar dem deterministiskt (INGEN OCR, INGEN
 * AI/vision), och landar dem som `BuildingImageCandidate`-rader (PENDING) -
 * ALDRIG en canonical byggnadsbild direkt. Körs PER DOKUMENT, anropad
 * explicit - ingen automatisk körning vid import, ingen massbearbetning av
 * hela arkivet (STOPPREGEL).
 */
export interface BuildingImageDiscoveryResult {
  documentId: string;
  brfId: string;
  pageCount: number;
  imagesDiscovered: number;
  imagesSkippedDuplicate: number;
  imagesUnusable: number;
  candidatesCreated: number;
  classificationCounts: Record<string, number>;
  durationMs: number;
  warnings: string[];
}

// Bytes/pixel per pdfjs ImageKind - se pdf-image-extractor.ts.
function bytesPerPixelForKind(kind: number): 1 | 3 | 4 | null {
  if (kind === 1) return 1;
  if (kind === 2) return 3;
  if (kind === 3) return 4;
  return null;
}

@Injectable()
export class BuildingImageDiscoveryService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  async runForDocument(
    documentId: string,
  ): Promise<BuildingImageDiscoveryResult> {
    const started = Date.now();
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        brfId: true,
        title: true,
        storagePath: true,
      },
    });
    if (!document) {
      throw new NotFoundException(`Document ${documentId} hittades inte.`);
    }

    const pageTexts = await this.prisma.documentText.findMany({
      where: { documentId },
      select: { pageNumber: true, rawText: true },
    });
    const pageTextByNumber = new Map(
      pageTexts.map((p) => [p.pageNumber, p.rawText] as const),
    );

    const warnings: string[] = [];
    const classificationCounts: Record<string, number> = {};
    let imagesDiscovered = 0;
    let imagesSkippedDuplicate = 0;
    let imagesUnusable = 0;
    let candidatesCreated = 0;

    const pdfBuffer = await this.storage.read(document.storagePath);
    const { pageCount, images: extractedImages } =
      await extractEmbeddedImages(pdfBuffer);
    imagesDiscovered = extractedImages.length;

    for (const image of extractedImages) {
      const imageHash = crypto
        .createHash('sha256')
        .update(image.rgbData)
        .digest('hex');

      const bytesPerPixel = bytesPerPixelForKind(image.kind);
      let classification: BuildingImageClassification;
      let reasonCodes: string[];
      if (!bytesPerPixel) {
        classification = 'UNKNOWN';
        reasonCodes = ['IMAGE_DATA_UNAVAILABLE'];
        warnings.push(
          `Sida ${image.pageNumber}: okänt bildformat (kind=${image.kind}), hoppade över klassificering av pixeldata.`,
        );
      } else {
        const stats = computePixelStats(
          image.rgbData,
          image.width,
          image.height,
          bytesPerPixel,
        );
        const pageText = pageTextByNumber.get(image.pageNumber) ?? null;
        const result = classifyBuildingImageCandidate({ stats, pageText });
        classification = result.classification;
        reasonCodes = result.reasonCodes;
      }
      classificationCounts[classification] =
        (classificationCounts[classification] ?? 0) + 1;
      if (classification === 'UNUSABLE' || classification === 'UNKNOWN') {
        imagesUnusable++;
      }

      let storagePath: string;
      try {
        const pngBuffer = bytesPerPixel
          ? encodeRgbToPng(image.rgbData, image.width, image.height, image.kind)
          : image.rgbData;
        storagePath = await this.storage.save({
          brfId: document.brfId,
          documentId: document.id,
          fileName: `building-image-candidate-p${image.pageNumber}-${imageHash.slice(0, 8)}.png`,
          data: pngBuffer,
        });
      } catch (err) {
        warnings.push(
          `Sida ${image.pageNumber}: kunde inte konvertera/spara bild (${(err as Error).message}).`,
        );
        continue;
      }

      try {
        const { sourceReferenceId } = await createBuildingImageSource(
          this.prisma,
          {
            documentId: document.id,
            documentTitle: document.title,
            pageNumber: image.pageNumber,
          },
        );
        await this.prisma.buildingImageCandidate.create({
          data: {
            brfId: document.brfId,
            documentId: document.id,
            pageNumber: image.pageNumber,
            imageHash,
            storagePath,
            width: image.width,
            height: image.height,
            classification,
            reasonCodes,
            sourceReferenceId,
          },
        });
        candidatesCreated++;
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          // BRF-064-mönstret: dedupe-nyckeln (documentId+pageNumber+imageHash)
          // slog till - kandidaten finns redan, ingen dubblettrad skapas.
          // Den nyss sparade PNG-filen blir föräldralös men ofarlig (ingen
          // DB-rad pekar på den) - samma accepterade avvägning som
          // documents.service.ts's motsvarande P2002-hantering.
          imagesSkippedDuplicate++;
          continue;
        }
        throw err;
      }
    }

    return {
      documentId: document.id,
      brfId: document.brfId,
      pageCount,
      imagesDiscovered,
      imagesSkippedDuplicate,
      imagesUnusable,
      candidatesCreated,
      classificationCounts,
      durationMs: Date.now() - started,
      warnings,
    };
  }
}
