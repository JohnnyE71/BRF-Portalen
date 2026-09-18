import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { OcrService } from './ocr.service';
import { buildScannedPdf } from './__fixtures__/build-scanned-pdf';
import { BoardExtractionService } from '../board-extraction/board-extraction.service';
import {
  DataQuality,
  DocumentStatus,
  DocumentType,
  ExtractionMethod,
  SourceType,
  VerificationStatus,
} from '../../generated/prisma/client';

/**
 * BRF-021B2 DEL 24: riktig integrationstest mot dev-databasen OCH den
 * riktiga lokala StorageProvidern (samma som produktion) - INGEN extern
 * webbkälla. PDF-fixturerna är RIKTIGA, giltiga, helt bildbaserade PDF:er
 * byggda lokalt (se build-scanned-pdf.ts), så hela kedjan
 * rastrering→tesseract.js→DocumentText övas på riktigt, deterministiskt
 * och offline (efter första körningens engångs-nedladdning av den
 * allmänna svenska språkmodellen, se ocr-engine.ts).
 *
 * OCR-anrop är genuint tidskrävande (WASM-motor + bildigenkänning) - detta
 * test har därför medvetet FÅ, RIKTIGA OCR-körningar (en delad fixtur)
 * plus flera BILLIGA guard-/felhanteringstester som aldrig når OCR-motorn.
 */
describe('OcrService.runOcr() (BRF-021B2, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let storage: LocalFilesystemStorageProvider;
  let service: OcrService;
  let boardExtraction: BoardExtractionService;
  const createdBrfIds: string[] = [];
  const createdDocumentIds: string[] = [];
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    storage = new LocalFilesystemStorageProvider();
    service = new OcrService(prisma, storage);
    boardExtraction = new BoardExtractionService(prisma);
  }, 30000);

  afterAll(async () => {
    if (createdDocumentIds.length > 0) {
      await prisma.boardMember.deleteMany({
        where: { documentId: { in: createdDocumentIds } },
      });
      await prisma.document.deleteMany({
        where: { id: { in: createdDocumentIds } },
      });
    }
    if (createdBrfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
    }
    if (createdSourceIds.length > 0) {
      await prisma.sourceReference.deleteMany({
        where: { sourceId: { in: createdSourceIds } },
      });
      await prisma.source.deleteMany({
        where: { id: { in: createdSourceIds } },
      });
    }
    // Städa testfixturernas riktiga filer, annars läcker varje testkörning
    // en ny mapp under backend/storage/brfs/ i all evighet.
    //
    // BRF-104 gav StorageProvider ett `deleteFile()`, men det raderar med
    // avsikt bara EN fil och aldrig en katalog. Denna städning tar bort
    // hela testets BRF-katalog och gör det därför fortfarande direkt mot
    // filsystemet - scopat till en brfId testet självt skapat.
    for (const brfId of createdBrfIds) {
      await fs.rm(path.resolve(process.cwd(), 'storage', 'brfs', brfId), {
        recursive: true,
        force: true,
      });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createTestBrf(seed: number) {
    const brf = await prisma.brf.create({
      data: { name: `Brf OCR-test ${seed}`, municipality: 'Testkommun-Ocr' },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  /** Skapar ett RIKTIGT Document (sparat via den riktiga StorageProvidern) med given status och (valfri) redan sparad text. */
  async function createTestDocument(input: {
    brfId: string;
    pdfBuffer: Buffer;
    status: DocumentStatus;
    fiscalYear?: number | null;
    seedText?: { pageNumber: number; rawText: string }[];
  }) {
    const source = await prisma.source.create({
      data: { type: SourceType.MANUAL_ENTRY, capturedAt: new Date() },
    });
    createdSourceIds.push(source.id);

    const documentId = `test-ocr-${Math.random().toString(36).slice(2)}`;
    const storagePath = await storage.save({
      brfId: input.brfId,
      documentId,
      fileName: 'original.pdf',
      data: input.pdfBuffer,
    });

    const document = await prisma.document.create({
      data: {
        id: documentId,
        brfId: input.brfId,
        documentType: DocumentType.ANNUAL_REPORT,
        title: 'OCR-testdokument',
        fiscalYear: input.fiscalYear ?? null,
        originalFileName: 'test.pdf',
        storagePath,
        fileHash: `hash-${documentId}`,
        fileSizeBytes: input.pdfBuffer.length,
        mimeType: 'application/pdf',
        status: input.status,
        sourceId: source.id,
      },
    });
    createdDocumentIds.push(document.id);

    if (input.seedText) {
      await prisma.documentText.createMany({
        data: input.seedText.map((t) => ({
          documentId: document.id,
          pageNumber: t.pageNumber,
          rawText: t.rawText,
          extractionMethod: ExtractionMethod.PDF_TEXT_LAYER,
        })),
      });
    }

    return document;
  }

  // ------------------------------------------------------------------
  // Billiga guard-/felhanteringstester - når ALDRIG OCR-motorn.
  // ------------------------------------------------------------------

  it('kastar NotFoundException för ett okänt Document', async () => {
    await expect(service.runOcr('finns-inte')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('är idempotent no-op för ett dokument som redan har text (TEXT_EXTRACTED) - ingen OCR körs', async () => {
    const brf = await createTestBrf(Date.now() + 1);
    const fakePdf = await buildScannedPdf([['Oanvänd sida']]);
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: fakePdf,
      status: DocumentStatus.TEXT_EXTRACTED,
      seedText: [{ pageNumber: 1, rawText: 'Redan extraherad text (native).' }],
    });

    const result = await service.runOcr(document.id);
    expect(result.alreadyExtracted).toBe(true);
    expect(result.pagesWithText).toBe(1);

    const texts = await prisma.documentText.findMany({
      where: { documentId: document.id },
    });
    expect(texts).toHaveLength(1);
    expect(texts[0].extractionMethod).toBe(ExtractionMethod.PDF_TEXT_LAYER); // orört, ingen OCR körde över det
  });

  it('kastar ConflictException om OCR redan pågår (OCR_RUNNING)', async () => {
    const brf = await createTestBrf(Date.now() + 2);
    const fakePdf = await buildScannedPdf([['Sida']]);
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: fakePdf,
      status: DocumentStatus.OCR_RUNNING,
    });

    await expect(service.runOcr(document.id)).rejects.toThrow(
      ConflictException,
    );
  });

  it('BRF-064: onModuleInit() (orphan recovery) återställer ett dokument övergivet i OCR_RUNNING till OCR_REQUIRED - verkligt fynd (en oväntad backend-omstart mitt i TEXT_EXTRACTION, BRF-064 300-BRF-körningen) som annars hade lämnat dokumentet permanent ofångbart för alla framtida körningar', async () => {
    const brf = await createTestBrf(Date.now() + 20);
    const fakePdf = await buildScannedPdf([['Sida']]);
    const orphaned = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: fakePdf,
      status: DocumentStatus.OCR_RUNNING,
    });
    // Ett dokument i en HELT ANNAN status (t.ex. redan klart) ska INTE röras.
    const untouched = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: fakePdf,
      status: DocumentStatus.TEXT_EXTRACTED,
    });

    await service.onModuleInit();

    const afterOrphaned = await prisma.document.findUniqueOrThrow({
      where: { id: orphaned.id },
    });
    expect(afterOrphaned.status).toBe(DocumentStatus.OCR_REQUIRED);

    const afterUntouched = await prisma.document.findUniqueOrThrow({
      where: { id: untouched.id },
    });
    expect(afterUntouched.status).toBe(DocumentStatus.TEXT_EXTRACTED);

    // Nu återupptagbar - runOcr() accepterar OCR_REQUIRED som ett normalt
    // ingångsläge, precis som vilket annat oprocessat dokument som helst.
    const resumed = await service.runOcr(orphaned.id);
    expect(resumed.status).toBe(DocumentStatus.TEXT_EXTRACTED);
  });

  it('kastar UnprocessableEntityException för ett dokument som inte behöver/kan OCR:as (t.ex. UPLOADED)', async () => {
    const brf = await createTestBrf(Date.now() + 3);
    const fakePdf = await buildScannedPdf([['Sida']]);
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: fakePdf,
      status: DocumentStatus.UPLOADED,
    });

    await expect(service.runOcr(document.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('BRF-064: ett dokument vars originalfil saknas i lagringen (verkligt fynd, BRF-021B2: 3 av 423 dokument) kastar ett tydligt SOURCE_FILE_MISSING-fel istället för ett rått, odifferentierat ENOENT/500 - dokumentets status ändras aldrig (aldrig claimad för ett försök som med säkerhet inte kan lyckas)', async () => {
    const brf = await createTestBrf(Date.now() + 21);
    const fakePdf = await buildScannedPdf([['Sida']]);
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: fakePdf,
      status: DocumentStatus.OCR_REQUIRED,
    });

    // Simulera exakt den verkliga, redan observerade situationen: DB-raden
    // finns, men den fysiska filen är borta (t.ex. en lagringslucka som i
    // BRF-021B2) - radera bara filen, rör aldrig Document-raden.
    const fullPath = path.resolve(
      process.cwd(),
      'storage',
      document.storagePath,
    );
    await fs.rm(fullPath);

    await expect(service.runOcr(document.id)).rejects.toThrow(
      /SOURCE_FILE_MISSING/,
    );

    const afterAttempt = await prisma.document.findUniqueOrThrow({
      where: { id: document.id },
    });
    expect(afterAttempt.status).toBe(DocumentStatus.OCR_REQUIRED); // ALDRIG claimad
  });

  it('BRF-062 DEL 9: ett dokument med fler sidor än MAX_OCR_PAGES avvisas INNAN någon sida ens rastreras/OCR:as (ingen väntan på riktig OCR)', async () => {
    const brf = await createTestBrf(Date.now() + 5);
    // 61 sidor (MAX_OCR_PAGES=60+1) - varje sida är nästan tom, så själva
    // PDF-byggandet är snabbt. Avgörande: rejection sker nu direkt via
    // `totalPages` (pdf.numPages, känt utan rendering) - se
    // openPdfForRasterization() - INTE efter att ha rastrerat alla 61
    // sidor som tidigare, så detta test förblir snabbt även om det byggde
    // en riktig, giltig PDF.
    const pages = Array.from({ length: 61 }, () => ['x']);
    const oversizedPdf = await buildScannedPdf(pages);
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: oversizedPdf,
      status: DocumentStatus.OCR_REQUIRED,
    });

    await expect(service.runOcr(document.id)).rejects.toThrow(
      /61 sidor.*överskrider OCR-gränsen på 60/,
    );

    const fresh = await prisma.document.findUniqueOrThrow({
      where: { id: document.id },
    });
    expect(fresh.status).toBe(DocumentStatus.EXTRACTION_FAILED);
    const texts = await prisma.documentText.findMany({
      where: { documentId: document.id },
    });
    expect(texts).toHaveLength(0);
  }, 30000);

  it('ett OCR-fel (trasig lagrad fil) lämnar Document/original intakt, sätter EXTRACTION_FAILED, kastar - skriver ALDRIG en tom DocumentText som giltigt resultat', async () => {
    const brf = await createTestBrf(Date.now() + 4);
    // En ogiltig PDF (bara text, ingen riktig PDF-struktur) - rastreringen
    // ska kastas innan OCR-motorn ens startas.
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: Buffer.from('detta är inte en giltig PDF'),
      status: DocumentStatus.OCR_REQUIRED,
    });

    await expect(service.runOcr(document.id)).rejects.toThrow();

    const fresh = await prisma.document.findUniqueOrThrow({
      where: { id: document.id },
    });
    expect(fresh.status).toBe(DocumentStatus.EXTRACTION_FAILED);
    // originalfilen (storagePath) och Document-raden finns kvar - inget raderat.
    expect(await storage.exists(fresh.storagePath)).toBe(true);
    const texts = await prisma.documentText.findMany({
      where: { documentId: document.id },
    });
    expect(texts).toHaveLength(0);
  });

  // ------------------------------------------------------------------
  // Riktiga OCR-körningar - EN delad fixtur, återanvänd över flera tester.
  // ------------------------------------------------------------------

  describe('riktig OCR-körning mot en syntetisk, helt bildbaserad "skannad" PDF', () => {
    let brfId: string;
    let documentId: string;
    const BOARD_PAGE = [
      'Förvaltningsberättelse',
      'Styrelsen har under året bestått av',
      'Anna Andersson, Ordförande',
      'Peter Karlsson, Ledamot',
      'Maria Svensson, Suppleant',
      'Organisationsnummer 716411-6597',
    ];
    const BLANK_PAGE_LINES: string[] = [];

    beforeAll(async () => {
      const brf = await createTestBrf(Date.now() + 100);
      brfId = brf.id;
      const pdf = await buildScannedPdf([
        BOARD_PAGE,
        ['Sida två, utan styrelseinnehåll.'],
        BLANK_PAGE_LINES,
      ]);
      const document = await createTestDocument({
        brfId,
        pdfBuffer: pdf,
        status: DocumentStatus.OCR_REQUIRED,
        fiscalYear: 2025,
      });
      documentId = document.id;
    }, 30000);

    it('kör OCR, skapar DocumentText med extractionMethod=OCR + ocrEngine, sidnummer bevarade, status blir TEXT_EXTRACTED', async () => {
      const result = await service.runOcr(documentId);

      expect(result.alreadyExtracted).toBe(false);
      expect(result.status).toBe(DocumentStatus.TEXT_EXTRACTED);
      expect(result.pagesProcessed).toBe(3);
      expect(result.engine).toContain('tesseract.js');
      expect(result.language).toBe('swe');

      const texts = await prisma.documentText.findMany({
        where: { documentId },
        orderBy: { pageNumber: 'asc' },
      });
      // Sida 3 (blank) förväntas INTE ge text - "tom OCR avvisas" per sida.
      expect(
        texts.every((t) => t.extractionMethod === ExtractionMethod.OCR),
      ).toBe(true);
      expect(texts.every((t) => t.ocrEngine && t.ocrEngine.length > 0)).toBe(
        true,
      );
      // DEL 5: sidnummer BEVARADE - sida 1:s text ska innehålla styrelseinnehållet, inte sida 2:s.
      const page1 = texts.find((t) => t.pageNumber === 1);
      expect(page1?.rawText.toLowerCase()).toContain('styrelsen');
      expect(page1?.rawText).toMatch(/Andersson/);

      const fresh = await prisma.document.findUniqueOrThrow({
        where: { id: documentId },
      });
      expect(fresh.status).toBe(DocumentStatus.TEXT_EXTRACTED);
    }, 60000);

    it('är idempotent: ett andra anrop efter en lyckad körning är ett no-op (alreadyExtracted), skapar inga extra DocumentText-rader', async () => {
      const before = await prisma.documentText.count({ where: { documentId } });
      const second = await service.runOcr(documentId);
      expect(second.alreadyExtracted).toBe(true);
      const after = await prisma.documentText.count({ where: { documentId } });
      expect(after).toBe(before);
    }, 30000);

    it('OCR-texten kan matas till den BEFINTLIGA board-extraction-modulen (BRF-021B) - ger korrekt reportingYear, sida och evidens som faktiskt förekommer i OCR-texten', async () => {
      const extraction = await boardExtraction.runForDocument(documentId);
      expect(extraction.sectionFound).toBe(true);
      expect(extraction.reportingYear).toBe(2025);
      expect(extraction.pageNumber).toBe(1);
      expect(extraction.membersFound).toBeGreaterThan(0);

      const members = await prisma.boardMember.findMany({
        where: { brfId, documentId },
        include: { sourceReference: true },
      });
      expect(members.length).toBe(extraction.membersFound);
      for (const m of members) {
        expect(m.reportingYear).toBe(2025);
        expect(m.dataQuality).toBe(DataQuality.INFERRED);
        expect(m.verificationStatus).toBe(VerificationStatus.UNVERIFIED);
        expect(m.sourceReference.pageNumber).toBe(1);
        // DEL 19: evidensen (excerpt) måste faktiskt komma från OCR-texten -
        // ingen syntetisk/gissad evidens.
        const page1Text = (
          await prisma.documentText.findFirst({
            where: { documentId, pageNumber: 1 },
          })
        )?.rawText;
        expect(page1Text).toBeTruthy();
        expect(page1Text!.toLowerCase()).toContain(
          m.sourceReference.excerpt!.toLowerCase().slice(0, 15),
        );
      }

      const names = members.map((m) => m.name);
      expect(names).toEqual(expect.arrayContaining(['Anna Andersson']));

      // Idempotens (DEL 9/13, återbekräftat med OCR-källa): omkörning skapar ingen dubblett.
      const rerun = await boardExtraction.runForDocument(documentId);
      expect(rerun.membersCreated).toBe(0);
      const countAfter = await prisma.boardMember.count({
        where: { brfId, documentId },
      });
      expect(countAfter).toBe(members.length);
    }, 60000);
  });

  it('en syntetisk, helt tom/oläslig "skannad" sida ger INGEN falsk TEXT_EXTRACTED - dokumentet kvarstår OCR_REQUIRED, ingen BoardMember gissas fram', async () => {
    const brf = await createTestBrf(Date.now() + 200);
    const blankPdf = await buildScannedPdf([[]]); // helt vit sida, ingen text alls
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: blankPdf,
      status: DocumentStatus.OCR_REQUIRED,
    });

    const result = await service.runOcr(document.id);
    expect(result.pagesWithText).toBe(0);
    expect(result.status).toBe(DocumentStatus.OCR_REQUIRED);
    expect(
      result.warnings.some((w) => w.includes('Ingen sida gav läsbar text')),
    ).toBe(true);

    const fresh = await prisma.document.findUniqueOrThrow({
      where: { id: document.id },
    });
    expect(fresh.status).toBe(DocumentStatus.OCR_REQUIRED);

    const extraction = await boardExtraction.runForDocument(document.id);
    expect(extraction.membersFound).toBe(0);
  }, 60000);

  it('en oklar/otydlig styrelserad i OCR-texten ger inget gissat fynd (samma "hellre inget än fel"-princip som BRF-021B)', async () => {
    const brf = await createTestBrf(Date.now() + 300);
    const pdf = await buildScannedPdf([
      [
        'Styrelsen',
        'Anna Andersson',
        'Peter Karlsson',
        '(ingen rolltext angiven)',
      ],
    ]);
    const document = await createTestDocument({
      brfId: brf.id,
      pdfBuffer: pdf,
      status: DocumentStatus.OCR_REQUIRED,
      fiscalYear: 2024,
    });

    const ocrResult = await service.runOcr(document.id);
    expect(ocrResult.pagesWithText).toBeGreaterThan(0);

    const extraction = await boardExtraction.runForDocument(document.id);
    // Namnen står utan rollord i direkt anslutning - motorn ska INTE gissa en roll.
    expect(extraction.membersFound).toBe(0);
    const count = await prisma.boardMember.count({
      where: { documentId: document.id },
    });
    expect(count).toBe(0);
  }, 60000);
});
