import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { STORAGE_PROVIDER } from '../storage/storage-provider.interface';
import type { StorageProvider } from '../storage/storage-provider.interface';
import { openPdfForRasterization } from './pdf-rasterizer';
import { OcrEngine } from './ocr-engine';
import {
  DocumentStatus,
  ExtractionMethod,
} from '../../generated/prisma/client';

// DEL 11: sidgräns - en rimlig övre gräns för en förenings årsredovisning.
// En OCR-körning är dyr per sida (sekunder), så detta är ett medvetet tak,
// inte en godtycklig siffra - motsvarande MAX_PDF_SIZE_BYTES (BRF-003) för
// filstorlek, fast för sidantal.
export const MAX_OCR_PAGES = 60;

// En låg genomsnittlig Tesseract-confidence (0-100) är inte ett fel i sig
// (dokumentet kan fortfarande vara delvis läsbart), men ska synas som en
// varning i resultatet (DEL 16) - inte tystas.
const LOW_CONFIDENCE_WARNING_THRESHOLD = 60;

export interface OcrPageOutcome {
  pageNumber: number;
  textLength: number;
  confidence: number;
}

export interface OcrRunResult {
  documentId: string;
  status: DocumentStatus;
  pagesProcessed: number;
  pagesWithText: number;
  durationMs: number;
  engine: string;
  language: string;
  averageConfidence: number | null;
  pages: OcrPageOutcome[];
  warnings: string[];
  /** true om detta var ett idempotent no-op-svar (dokumentet hade redan text) - ingen ny OCR kördes. */
  alreadyExtracted: boolean;
}

/**
 * BRF-021B2: generell OCR-fallback för dokument vars native textextraktion
 * (BRF-003, `TextExtractionService`) inte gav någon extraherbar text
 * (`Document.status = OCR_REQUIRED`). Producerar SAMMA kontrakt som den
 * native extraktionen - `DocumentText`-rader, `Document.status =
 * TEXT_EXTRACTED` vid framgång - så att INGEN nedströms modul (fulltext-
 * sökning, board-extraction, framtida extraktioner, DEL 22) behöver veta
 * om texten kom från PDF:ens textlager eller OCR. Skiljs bara åt via
 * `DocumentText.extractionMethod` (rent provenance, se schema.prisma).
 *
 * Startas ALDRIG automatiskt (DEL 14) - bara via en explicit
 * `POST /documents/:id/ocr`.
 */
@Injectable()
export class OcrService implements OnModuleInit {
  private readonly logger = new Logger(OcrService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  /**
   * BRF-064: orphan recovery för DEL 9:s DB-baserade "claim"-lås
   * (OCR_RUNNING sätts INNAN det dyra arbetet startar, se runOcr() nedan).
   * Utan detta blir ett dokument permanent fast i OCR_RUNNING om processen
   * dör mitt i (t.ex. en oväntad backend-omstart under TEXT_EXTRACTION,
   * se CLAUDE.md "Känd miljöinstabilitet") - runTextExtractionStep()
   * väljer ENDAST status=OCR_REQUIRED, så ett sådant dokument skulle
   * annars aldrig plockas upp igen av någon framtida körning. Samma
   * mönster som BrfEnrichmentRun/BulkDiscoveryRun m.fl. (BRF-052/053) -
   * en kvarvarande RUNNING-liknande status vid processuppstart är per
   * definition övergiven, återställs till startpunkten (OCR_REQUIRED,
   * redan ett accepterat retry-ingångsläge för runOcr() ovan) så nästa
   * TEXT_EXTRACTION-steg (eller en manuell POST /documents/:id/ocr)
   * plockar upp den normalt - ingen data förloras (originalfilen och en
   * eventuell tidigare DocumentText-rad rörs aldrig här).
   */
  async onModuleInit(): Promise<void> {
    const recovered = await this.prisma.document.updateMany({
      where: { status: 'OCR_RUNNING' },
      data: { status: 'OCR_REQUIRED' },
    });
    if (recovered.count > 0) {
      this.logger.warn(
        `${recovered.count} Document-rad(er) var OCR_RUNNING vid uppstart - återställda till OCR_REQUIRED (avbruten av en tidigare processomstart).`,
      );
    }
  }

  /**
   * BRF-022B DEL 14: valfri progress-callback (documentId-oberoende sido-
   * effekt, ingen ny OCR-motor) - anropas EFTER varje bearbetad sida så en
   * anropare (t.ex. WorkQueueExecutorService) kan spegla GENUIN sid-för-sid-
   * progress. Default no-op - bakåtkompatibelt, ingen befintlig anropare
   * (OcrController, BRF-021B2) påverkas.
   */
  async runOcr(
    documentId: string,
    onPageComplete?: (pagesProcessed: number, totalPages: number) => void,
  ): Promise<OcrRunResult> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException(
        `Document med id ${documentId} hittades inte.`,
      );
    }

    // DEL 9: idempotent no-op om dokumentet redan har text (från OCR eller
    // native extraktion) - ingen omkörning, ingen dubblettskrivning.
    if (
      document.status === DocumentStatus.TEXT_EXTRACTED ||
      document.status === DocumentStatus.INDEXED
    ) {
      const existingPages = await this.prisma.documentText.findMany({
        where: { documentId },
        select: { pageNumber: true, rawText: true },
        orderBy: { pageNumber: 'asc' },
      });
      return {
        documentId,
        status: document.status,
        pagesProcessed: 0,
        pagesWithText: existingPages.length,
        durationMs: 0,
        engine: OcrEngine.engineLabel,
        language: 'swe',
        averageConfidence: null,
        pages: existingPages.map((p) => ({
          pageNumber: p.pageNumber,
          textLength: p.rawText.length,
          confidence: -1,
        })),
        warnings: [],
        alreadyExtracted: true,
      };
    }

    if (document.status === DocumentStatus.OCR_RUNNING) {
      throw new ConflictException(
        'OCR körs redan för detta dokument - vänta tills den pågående körningen är klar.',
      );
    }

    if (
      document.status !== DocumentStatus.OCR_REQUIRED &&
      document.status !== DocumentStatus.EXTRACTION_FAILED
    ) {
      throw new UnprocessableEntityException(
        `OCR görs endast för dokument markerade OCR_REQUIRED (eller ett tidigare misslyckat OCR-försök) - nuvarande status: ${document.status}.`,
      );
    }

    // BRF-064: kontrollerad, explicit SOURCE_FILE_MISSING-kontroll INNAN
    // dokumentet claimas (OCR_RUNNING) - upptäckt via en riktig, redan
    // dokumenterad (BRF-021B2) lagringslucka (3 av 423 dokument saknar sin
    // original.pdf). Utan denna kontroll skulle ett rått Node ENOENT från
    // `storage.read()` längre ner fångas av det generella try/catch-blocket
    // och ge ett odifferentierat 500 "Internal server error" - fortfarande
    // korrekt STATUS-hantering (EXTRACTION_FAILED sätts redan där), men ett
    // otydligt API-svar. Detta ger istället ett tydligt, avsett 422-fel
    // UTAN att onödigtvis claima/flimra dokumentets status för ett försök
    // som med säkerhet aldrig kan lyckas.
    const sourceFileExists = await this.storage.exists(document.storagePath);
    if (!sourceFileExists) {
      throw new UnprocessableEntityException(
        `SOURCE_FILE_MISSING: originalfilen saknas i lagringen (${document.storagePath}) - kan inte OCR:as. Originalet behöver laddas upp på nytt.`,
      );
    }

    // DEL 9: enkelt DB-baserat lås mot en samtidig andra körning på SAMMA
    // dokument - "claim" innan något dyrt arbete startar.
    await this.prisma.document.update({
      where: { id: documentId },
      data: { status: DocumentStatus.OCR_RUNNING },
    });

    const startedAt = Date.now();
    const engine = new OcrEngine();
    const warnings: string[] = [];

    try {
      const buffer = await this.storage.read(document.storagePath);

      // BRF-062 DEL 6/7/9: rastrerar och OCR:ar EN sida i taget (se
      // pdf-rasterizer.ts) istället för att hålla hela dokumentets
      // rastrerade sidor i minnet samtidigt - den tidigare, empiriskt
      // bekräftade orsaken till minnestoppar på 800MB-2GB för stora
      // dokument. Sidantalet är okänt förrän generatorn faktiskt itererar
      // klart, så MAX_OCR_PAGES-gränsen kontrolleras LÖPANDE (avbryter så
      // fort den överskrids) istället för i förväg.
      const { totalPages, pages } = await openPdfForRasterization(buffer);
      if (totalPages > MAX_OCR_PAGES) {
        throw new Error(
          `Dokumentet har ${totalPages} sidor - överskrider OCR-gränsen på ${MAX_OCR_PAGES} sidor.`,
        );
      }

      await engine.init();
      const pageOutcomes: (OcrPageOutcome & { text: string })[] = [];
      let pagesProcessed = 0;
      for await (const raster of pages) {
        pagesProcessed += 1;
        const result = await engine.recognizePage(raster.png);
        if (result.confidence < LOW_CONFIDENCE_WARNING_THRESHOLD) {
          warnings.push(
            `Sida ${raster.pageNumber}: låg OCR-konfidens (${result.confidence.toFixed(0)}).`,
          );
        }
        pageOutcomes.push({
          pageNumber: raster.pageNumber,
          text: result.text,
          textLength: result.text.length,
          confidence: result.confidence,
        });
        onPageComplete?.(pageOutcomes.length, totalPages);
      }

      const nonEmpty = pageOutcomes.filter((p) => p.text.length > 0);
      const nonEmptyPageNumbers = nonEmpty.map((p) => p.pageNumber);

      // Samma idempotenta upsert-/städ-mönster som TextExtractionService
      // (BRF-003) - en omkörning ERSÄTTER per sida, skapar aldrig dubbletter.
      if (nonEmptyPageNumbers.length > 0) {
        await this.prisma.documentText.deleteMany({
          where: { documentId, pageNumber: { notIn: nonEmptyPageNumbers } },
        });
      } else {
        await this.prisma.documentText.deleteMany({ where: { documentId } });
      }
      for (const page of nonEmpty) {
        await this.prisma.documentText.upsert({
          where: {
            documentId_pageNumber: { documentId, pageNumber: page.pageNumber },
          },
          create: {
            documentId,
            pageNumber: page.pageNumber,
            rawText: page.text,
            extractionMethod: ExtractionMethod.OCR,
            ocrEngine: OcrEngine.engineLabel,
          },
          update: {
            rawText: page.text,
            extractionMethod: ExtractionMethod.OCR,
            ocrEngine: OcrEngine.engineLabel,
            extractedAt: new Date(),
          },
        });
      }

      // DEL 8: ingen falsk "klar" - bara sidor som FAKTISKT gav text räknas
      // som framgång. Om INGEN sida gav text lämnas dokumentet i
      // OCR_REQUIRED (omkörningsbart), aldrig TEXT_EXTRACTED.
      const finalStatus =
        nonEmpty.length > 0
          ? DocumentStatus.TEXT_EXTRACTED
          : DocumentStatus.OCR_REQUIRED;
      if (nonEmpty.length === 0) {
        warnings.push(
          'Ingen sida gav läsbar text - dokumentet kvarstår som OCR_REQUIRED.',
        );
      }
      await this.prisma.document.update({
        where: { id: documentId },
        data: { status: finalStatus, pageCount: pagesProcessed },
      });

      const confidences = pageOutcomes.map((p) => p.confidence);
      const averageConfidence =
        confidences.length > 0
          ? confidences.reduce((a, b) => a + b, 0) / confidences.length
          : null;

      return {
        documentId,
        status: finalStatus,
        pagesProcessed,
        pagesWithText: nonEmpty.length,
        durationMs: Date.now() - startedAt,
        engine: OcrEngine.engineLabel,
        language: 'swe',
        averageConfidence,
        pages: pageOutcomes.map((p) => ({
          pageNumber: p.pageNumber,
          textLength: p.textLength,
          confidence: p.confidence,
        })),
        warnings,
        alreadyExtracted: false,
      };
    } catch (err) {
      // DEL 8: ett OCR-fel raderar ALDRIG Document/original-PDF, skriver
      // ALDRIG en tom DocumentText som "giltigt" resultat - bara en synlig,
      // omkörningsbar felstatus.
      this.logger.warn(
        `OCR misslyckades för Document ${documentId}: ${(err as Error).message}`,
      );
      await this.prisma.document.update({
        where: { id: documentId },
        data: { status: DocumentStatus.EXTRACTION_FAILED },
      });
      throw err;
    } finally {
      await engine.terminate();
    }
  }
}
