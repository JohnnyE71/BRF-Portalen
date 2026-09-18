import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from './text-extraction.service';
import { DocumentsService } from './documents.service';
import {
  createTestPdfBuffer,
  createTestPdfBufferWithText,
  createTextlessPdfBuffer,
} from '../../test/fixtures/create-test-pdf';

function makeMulterFile(
  buffer: Buffer,
  originalname: string,
  mimetype = 'application/pdf',
): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    destination: '',
    filename: '',
    path: '',
    stream: undefined as never,
  };
}

/**
 * Integrationstest mot den lokala BRF-Portalen-dev-databasen (kräver att
 * brf-portalen-db kör). Skapar sin egen isolerade testBRF och städar bort
 * allt den skapat (Brf → cascade Document/DocumentText, samt Source-raderna)
 * i afterAll, så den delade utvecklingsdatan inte förorenas permanent.
 */
describe('DocumentsService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let storage: LocalFilesystemStorageProvider;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  let testBrfId: string;
  // Genereras EN gång och återanvänds där exakt samma filbytes/hash krävs
  // (pdf-lib inkluderar ett internt dokument-ID som annars skiljer sig
  // mellan anrop, vilket annars skulle ge olika SHA-256 för "samma" PDF).
  let sharedTestPdfBuffer: Buffer;
  const createdSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-doc-integration-'),
    );
    storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);
    sharedTestPdfBuffer = await createTestPdfBuffer();

    const brf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF ${Date.now()}`,
        organisationNumber: `TEST-${Date.now()}`,
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    // Fånga upp Source-id:n som skapades så de kan städas bort (Document→Source
    // har ingen cascade-delete i den riktningen).
    const docs = await prisma.document.findMany({
      where: { brfId: testBrfId },
      select: { sourceId: true },
    });
    for (const d of docs) {
      if (d.sourceId) createdSourceIds.push(d.sourceId);
    }
    await prisma.brf.delete({ where: { id: testBrfId } }); // cascade: document, document_text
    if (createdSourceIds.length > 0) {
      await prisma.source.deleteMany({
        where: { id: { in: createdSourceIds } },
      });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  it('laddar upp en textbaserad PDF, extraherar text och gör den sökbar', async () => {
    const file = makeMulterFile(sharedTestPdfBuffer, 'arsredovisning-2025.pdf');

    const result = await documentsService.uploadDocument(testBrfId, file, {
      documentType: 'ANNUAL_REPORT',
      title: 'Årsredovisning 2025',
      fiscalYear: 2025,
    });

    expect(result.document.status).toBe('TEXT_EXTRACTED');
    expect(result.document.pageCount).toBe(3);
    expect(result.document.extractedPageCount).toBe(3);
    expect(result.duplicateAcrossOtherBrfs).toEqual([]);

    // BRF-062A: scopad till testBRF:ens EGNA dokument. En oscopad sökning
    // (som tidigare) konkurrerar mot HELA den delade dev-databasens
    // dokument - "Tele2" är ett extremt vanligt, verkligt leverantörsnamn i
    // riktiga BRF-årsredovisningar (bekräftat: 12 riktiga träffar i den
    // delade databasen vid felsökningen av denna regression), så testets
    // egen, lågrelevanta 3-sidiga fixtur trängdes deterministiskt ut ur en
    // `LIMIT 10`-gräns i takt med att den delade datan växte över flera
    // sprintar - detta var INTE ett produktionsfel (sökningen fungerade
    // korrekt, rankad global sökning är avsett beteende), utan ett
    // testisoleringsproblem. Se DOKUMENTATION.md (BRF-062A) för den
    // fullständiga rotorsaksanalysen.
    const searchResults = await documentsService.searchText({
      q: 'Tele2',
      limit: 10,
      brfId: testBrfId,
    });
    const hit = searchResults.find((r) => r.documentId === result.document.id);
    expect(hit).toBeDefined();
    expect(hit?.pageNumber).toBe(2);
    expect(hit?.brfId).toBe(testBrfId);
  }, 30000);

  it('BRF-092 DEL 1/2/4: uppladdningssvaret OCH listForBrf() ger båda canonical provenance + digital/skannad-klassificering för samma dokument', async () => {
    // Egen, isolerad testförening (SAMMA mönster som BRF-062A-scope-testet
    // nedan) - INTE testBrfId. Ett tidigare försök återanvände testBrfId och
    // bröt då, tyst, ett HELT ANNAT befintligt tests oskrivna antagande att
    // testBrfId:s första dokument (documents[0], ingen orderBy) alltid är
    // just DET testets egna 3-sidiga fixtur - verifierat, reproducerat fel
    // (inte en gissning): "är idempotent vid omkörning..." (rad ~306) gav
    // `before=1` istället för det hårdkodade `toBe(3)` så fort ETT till
    // dokument fanns i samma testBrfId. Att dela en BRF mellan `it()`-block
    // i denna fil kräver alltså att ALLA delande tester är ordningsoberoende
    // - enklast och säkrast är att aldrig dela alls för ett nytt test.
    const ownBrf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-092-DEL1 ${Date.now()}`,
        organisationNumber: `TEST-BRF092-${Date.now()}`,
      },
    });
    try {
      const ownPdfBuffer = await createTestPdfBufferWithText([
        `BRF-092 testfixtur unik rad ${Date.now()}-${Math.random()}`,
      ]);
      const file = makeMulterFile(ownPdfBuffer, 'arsredovisning-brf092.pdf');

      const uploadResult = await documentsService.uploadDocument(
        ownBrf.id,
        file,
        {
          documentType: 'ANNUAL_REPORT',
          title: 'Årsredovisning BRF-092',
          fiscalYear: 2026,
        },
      );

      // Direkt i uppladdningssvaret (ingen manuell sourceUrl angiven ->
      // null, aldrig gissad) - CANONICAL eftersom createDocumentFromBuffer()
      // ALLTID sätter Document.sourceId vid skapande (BRF-091 DEL 12-15).
      expect(typeof uploadResult.document.provenance?.retrievedAt).toBe(
        'string',
      );
      expect(uploadResult.document.provenance).toEqual({
        sourceType: 'MANUAL_ENTRY',
        sourceName: 'Manuellt importerad',
        directDocumentUrl: null,
        discoveryPageUrl: null,
        retrievedAt: uploadResult.document.provenance?.retrievedAt,
        provenanceMode: 'CANONICAL',
      });
      // Riktig, native textbaserad PDF (1 sida, PDF_TEXT_LAYER) ->
      // DIGITAL_ORIGINAL med HIGH confidence, aldrig gissat från
      // textinnehåll.
      expect(uploadResult.document.classification).toEqual({
        classification: 'DIGITAL_ORIGINAL',
        confidence: 'HIGH',
        reasonCodes: ['NATIVE_TEXT_ALL_PAGES'],
        pageCounts: {
          total: 1,
          nativeTextLayer: 1,
          ocr: 0,
          manual: 0,
          unknownMethod: 0,
        },
      });

      // Samma resultat via listForBrf() - EN sanning, inte två separata
      // beräkningar som kan driva isär (BRF-072A-principen).
      const list = await documentsService.listForBrf(ownBrf.id);
      const listed = list.find((d) => d.id === uploadResult.document.id);
      expect(listed?.provenance).toEqual(uploadResult.document.provenance);
      expect(listed?.classification).toEqual(
        uploadResult.document.classification,
      );
    } finally {
      const docs = await prisma.document.findMany({
        where: { brfId: ownBrf.id },
        select: { sourceId: true },
      });
      await prisma.brf.delete({ where: { id: ownBrf.id } }); // cascade: document, document_text
      const sourceIds = docs
        .map((d) => d.sourceId)
        .filter((id): id is string => !!id);
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    }
  }, 30000);

  it('BRF-092 DEL 15: ett dokument utan Document.sourceId löser fortfarande provenance via LEGACY_FALLBACK, från en riktig DocumentCandidate - simulerar de 45 BRF-091-undantagen', async () => {
    // Egen, isolerad testförening - se motiveringen i testet ovan (aldrig
    // dela testBrfId med ett nytt, eget dokument).
    const ownBrf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-092-DEL15 ${Date.now()}`,
        organisationNumber: `TEST-BRF092B-${Date.now()}`,
      },
    });
    try {
      // Ett dokument utan sourceId kan bara uppstå via legacy-data (BRF-091s
      // hårdning gör att ALLA nya uppladdningar/importer alltid får sourceId
      // direkt) - skapas därför direkt via Prisma, inte via
      // uploadDocument().
      const legacyDoc = await prisma.document.create({
        data: {
          brfId: ownBrf.id,
          documentType: 'ANNUAL_REPORT',
          title: 'Legacy-dokument utan sourceId',
          originalFileName: 'legacy.pdf',
          storagePath: `test/legacy-${Date.now()}.pdf`,
          fileHash: `legacy-hash-${Date.now()}`,
          fileSizeBytes: 1000,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
      await prisma.documentCandidate.create({
        data: {
          brfId: ownBrf.id,
          url: 'https://legacy-example.invalid/arsredovisning.pdf',
          sourcePageUrl: 'https://legacy-example.invalid/dokument',
          sourceDomain: 'legacy-example.invalid',
          discoveryMethod: 'SVENSKBRF',
          status: 'APPROVED',
          importedDocumentId: legacyDoc.id,
        },
      });

      const list = await documentsService.listForBrf(ownBrf.id);
      const listed = list.find((d) => d.id === legacyDoc.id);
      expect(typeof listed?.provenance?.retrievedAt).toBe('string');
      expect(listed?.provenance).toEqual({
        sourceType: 'WEBSITE',
        sourceName: 'SvenskBRF',
        directDocumentUrl: 'https://legacy-example.invalid/arsredovisning.pdf',
        discoveryPageUrl: 'https://legacy-example.invalid/dokument',
        retrievedAt: listed?.provenance?.retrievedAt,
        provenanceMode: 'LEGACY_FALLBACK',
      });
    } finally {
      // brf.delete() kaskaderar document_candidate (onDelete: Cascade på
      // DocumentCandidate.brf) - ingen separat städning behövs för den.
      await prisma.brf.delete({ where: { id: ownBrf.id } });
    }
  }, 30000);

  it('BRF-062A: searchText() med brfId returnerar ENDAST träffar för den föreningen, oavsett hur många andra dokument i den delade databasen matchar samma sökterm', async () => {
    // Helt självförsörjande (DEL 7: får INTE bero på testordning) - skapar
    // en EGEN, isolerad testförening och laddar upp sin EGEN fixtur, istället
    // för att förlita sig på att ett tidigare test i filen redan kört.
    // Beviset gäller mekanismen (scope-filtret), inte bara att ETT specifikt
    // dokument råkar rankas tillräckligt högt - oavsett hur många ANDRA
    // BRF:er i den delade databasen som också nämner "gruppavtal" ska
    // scope-filtret ändå bara ge träffar för denna egna testförening.
    const scopedBrf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-062A-scope ${Date.now()}`,
        organisationNumber: `TEST-SCOPE-${Date.now()}`,
      },
    });
    try {
      const file = makeMulterFile(
        sharedTestPdfBuffer,
        'arsredovisning-scope-2025.pdf',
      );
      const uploaded = await documentsService.uploadDocument(
        scopedBrf.id,
        file,
        {
          documentType: 'ANNUAL_REPORT',
          title: 'Årsredovisning 2025 (scope-test)',
          fiscalYear: 2025,
        },
      );

      const scoped = await documentsService.searchText({
        q: 'gruppavtal',
        limit: 100,
        brfId: scopedBrf.id,
      });
      expect(scoped.length).toBeGreaterThan(0);
      for (const r of scoped) {
        expect(r.brfId).toBe(scopedBrf.id);
        expect(r.documentId).toBe(uploaded.document.id);
      }
    } finally {
      // Egen städning (SAMMA mönster som filens afterAll - Document→Source
      // har ingen cascade-delete i den riktningen, så source-raden måste
      // fångas upp och tas bort separat). Detta test skapar sin EGEN BRF
      // och får inte lämna den, dess dokument eller dess source-rad kvar.
      const docs = await prisma.document.findMany({
        where: { brfId: scopedBrf.id },
        select: { sourceId: true },
      });
      await prisma.brf.delete({ where: { id: scopedBrf.id } }); // cascade: document, document_text
      const sourceIds = docs
        .map((d) => d.sourceId)
        .filter((id): id is string => !!id);
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    }
  }, 30000);

  it('avvisar en andra uppladdning av exakt samma fil till samma BRF (dubblett)', async () => {
    const file = makeMulterFile(
      sharedTestPdfBuffer,
      'arsredovisning-2025-kopia.pdf',
    );

    await expect(
      documentsService.uploadDocument(testBrfId, file, {
        documentType: 'ANNUAL_REPORT',
        title: 'Kopia',
      }),
    ).rejects.toThrow();
  });

  it('är idempotent vid omkörning av textextraktion (skapar inga dubbla DocumentText-rader)', async () => {
    const documents = await prisma.document.findMany({
      where: { brfId: testBrfId },
    });
    const document = documents[0];

    const before = await prisma.documentText.count({
      where: { documentId: document.id },
    });
    await documentsService.reextract(document.id);
    const after = await prisma.documentText.count({
      where: { documentId: document.id },
    });

    expect(before).toBe(3);
    expect(after).toBe(3);
  }, 30000);

  it('markerar en PDF utan extraherbar text som OCR_REQUIRED istället för en falsk lyckad extraktion', async () => {
    const buffer = await createTextlessPdfBuffer();
    const file = makeMulterFile(buffer, 'skannad.pdf');

    const result = await documentsService.uploadDocument(testBrfId, file, {
      documentType: 'OTHER',
      title: 'Skannat dokument',
    });

    expect(result.document.status).toBe('OCR_REQUIRED');
    expect(result.document.extractedPageCount).toBe(0);
  }, 30000);

  it('strömmar tillbaka exakt samma bytes som laddades upp', async () => {
    const documents = await prisma.document.findMany({
      where: { brfId: testBrfId },
      orderBy: { uploadedAt: 'asc' },
    });
    const document = documents[0];

    const { stream } = await documentsService.getFileForStreaming(document.id);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
      );
    }
    const streamed = Buffer.concat(chunks);
    expect(streamed.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('kastar 404 (NotFoundException) för ett dokument som inte finns', async () => {
    await expect(documentsService.findOne('does-not-exist')).rejects.toThrow();
  });

  describe('BRF-097 — rullande sexårsfönster (manuell uppladdning, uploadDocument -> createDocumentFromBuffer)', () => {
    // Egen, dedikerad BRF-fixtur (BRF-092-mönstret, se scopedBrf ovan i
    // samma fil) - dessa tester skapar/avvisar flera egna dokument och ska
    // inte dela testBrfId med filens övriga, ordningskänsliga tester.
    let policyBrfId: string;
    const CURRENT_YEAR = new Date().getFullYear();
    const TOO_OLD_YEAR = CURRENT_YEAR - 7; // deterministiskt för gammalt oavsett vilket kalenderår testet körs

    beforeAll(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-097-manual ${Date.now()}`,
          organisationNumber: `TEST-097M-${Date.now()}`,
        },
      });
      policyBrfId = brf.id;
    });

    afterAll(async () => {
      const docs = await prisma.document.findMany({
        where: { brfId: policyBrfId },
        select: { sourceId: true },
      });
      const sourceIds = docs
        .map((d) => d.sourceId)
        .filter((id): id is string => !!id);
      await prisma.brf.delete({ where: { id: policyBrfId } }); // cascade: document, document_text
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    });

    it('avvisar manuell uppladdning av en TOO_OLD årsredovisning - DEL 22: manuell uppladdning kan inte kringgå policyn', async () => {
      const buffer = await createTestPdfBufferWithText([
        `BRF-097 manual TOO_OLD ${TOO_OLD_YEAR}`,
      ]);
      const file = makeMulterFile(buffer, `arsredovisning-${TOO_OLD_YEAR}.pdf`);

      await expect(
        documentsService.uploadDocument(policyBrfId, file, {
          documentType: 'ANNUAL_REPORT',
          title: `Årsredovisning ${TOO_OLD_YEAR}`,
          fiscalYear: TOO_OLD_YEAR,
        }),
      ).rejects.toThrow(/ANNUAL_REPORT_TOO_OLD/);

      const count = await prisma.document.count({
        where: { brfId: policyBrfId },
      });
      expect(count).toBe(0);
    });

    it('blockerar INTE en årsredovisning med UNKNOWN_YEAR (fiscalYear saknas) - DEL 5/30', async () => {
      const buffer = await createTestPdfBufferWithText([
        'BRF-097 manual UNKNOWN_YEAR',
      ]);
      const file = makeMulterFile(buffer, 'arsredovisning-okant-ar.pdf');

      const result = await documentsService.uploadDocument(policyBrfId, file, {
        documentType: 'ANNUAL_REPORT',
        title: 'Årsredovisning (okänt år)',
      });
      expect(result.document.fiscalYear).toBeNull();
    });

    it('policyn gäller ENDAST ANNUAL_REPORT - en annan dokumenttyp med samma gamla år blockeras INTE - DEL 24', async () => {
      const buffer = await createTestPdfBufferWithText([
        `BRF-097 manual BYLAWS ${TOO_OLD_YEAR}`,
      ]);
      const file = makeMulterFile(buffer, `stadgar-${TOO_OLD_YEAR}.pdf`);

      const result = await documentsService.uploadDocument(policyBrfId, file, {
        documentType: 'BYLAWS',
        title: 'Stadgar',
        fiscalYear: TOO_OLD_YEAR,
      });
      expect(result.document.fiscalYear).toBe(TOO_OLD_YEAR);
    });

    it('befintliga, gamla dokument lämnas helt orörda av policyn - DEL 15/31 (grandfathering)', async () => {
      // Simulerar ett REDAN BEFINTLIGT, gammalt dokument som importerades
      // INNAN denna policy fanns - skapat direkt via Prisma (inte via
      // uploadDocument/createDocumentFromBuffer), exakt som ett verkligt
      // pre-BRF-097-dokument aldrig passerade den nya kontrollen.
      const legacySource = await prisma.source.create({
        data: { type: 'MANUAL_ENTRY', capturedAt: new Date('2020-01-01') },
      });
      const legacyBuffer = await createTestPdfBufferWithText([
        'BRF-097 grandfather legacy 2015',
      ]);
      const crypto = await import('node:crypto');
      const legacyHash = crypto
        .createHash('sha256')
        .update(legacyBuffer)
        .digest('hex');
      const legacyDoc = await prisma.document.create({
        data: {
          brfId: policyBrfId,
          documentType: 'ANNUAL_REPORT',
          title: 'Årsredovisning 2015 (legacy, före BRF-097)',
          fiscalYear: 2015,
          originalFileName: 'arsredovisning-2015-legacy.pdf',
          storagePath: 'legacy/does-not-need-to-exist-for-this-test.pdf',
          fileHash: legacyHash,
          fileSizeBytes: legacyBuffer.length,
          mimeType: 'application/pdf',
          sourceId: legacySource.id,
        },
      });
      const before = await prisma.document.findUniqueOrThrow({
        where: { id: legacyDoc.id },
      });

      // Kör en helt orelaterad, EGEN uppladdning till SAMMA BRF (annat
      // innehåll, ELIGIBLE år) - detta är den typ av normal, framtida
      // aktivitet som INTE får påverka det redan existerande, gamla
      // dokumentet på något sätt.
      const otherBuffer = await createTestPdfBufferWithText([
        `BRF-097 grandfather unrelated-upload ${CURRENT_YEAR}`,
      ]);
      const otherFile = makeMulterFile(
        otherBuffer,
        `arsredovisning-${CURRENT_YEAR}.pdf`,
      );
      await documentsService.uploadDocument(policyBrfId, otherFile, {
        documentType: 'ANNUAL_REPORT',
        title: `Årsredovisning ${CURRENT_YEAR}`,
        fiscalYear: CURRENT_YEAR,
      });

      const after = await prisma.document.findUniqueOrThrow({
        where: { id: legacyDoc.id },
      });
      expect(after).toEqual(before);
    });
  });
});
