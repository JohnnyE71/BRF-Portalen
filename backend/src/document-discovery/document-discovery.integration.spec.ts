import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { DocumentsService } from '../documents/documents.service';
import { DocumentDiscoveryService } from './document-discovery.service';
import { SafeHttpClient } from './safe-fetch/safe-http-client';
import { PdfIdentityInspector } from './providers/pdf-identity-inspector';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './providers/discovery-provider.interface';
import { DiscoveryMethod, DocumentType } from '../../generated/prisma/client';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  createTestPdfBuffer,
  createTextlessPdfBuffer,
} from '../../test/fixtures/create-test-pdf';

/**
 * BRF-020A4: en minimal, INNEHÅLLSMÄSSIGT unik PDF per anrop (annan SHA-256
 * än `testPdfBuffer`/`testPdfBufferForDuplicateTest`) - annars kolliderar
 * `approveAndImport()`s dedupliceringslogik (samma filhash => samma,
 * redan importerade Document) med `DocumentCandidate.importedDocumentId`s
 * unika constraint när flera tester importerar "samma" fil.
 */
async function createUniquePdfBuffer(marker: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([300, 300]);
  page.drawText(`Unik testfixtur: ${marker}`, {
    x: 20,
    y: 260,
    size: 12,
    font,
  });
  return Buffer.from(await doc.save());
}

/** Testdubblett - returnerar ett fast, i förväg bestämt facit istället för att crawla en riktig webbplats. */
class FakeDiscoveryProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  public callCount = 0;

  constructor(private readonly results: DiscoveryCandidateInput[]) {}

  discover(): Promise<DiscoveryCandidateInput[]> {
    this.callCount += 1;
    return Promise.resolve(this.results);
  }
}

/** Testdubblett för SafeHttpClient - returnerar redan i minnet genererade bytes, inget nätverksanrop. */
class FakeSafeHttpClient {
  constructor(
    private readonly responsesByUrl: Map<
      string,
      { body: Buffer; contentType?: string }
    >,
  ) {}

  fetch(url: string) {
    const response = this.responsesByUrl.get(url);
    if (!response) {
      throw new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`);
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: 200,
      headers: { 'content-type': response.contentType ?? 'application/pdf' },
      body: response.body,
    });
  }
}

describe('DocumentDiscoveryService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let storage: LocalFilesystemStorageProvider;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  let testBrfId: string;
  let testPdfBuffer: Buffer;
  let testPdfBufferForDuplicateTest: Buffer;
  const cleanupSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-discovery-integration-'),
    );
    storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);
    testPdfBuffer = await createTestPdfBuffer();
    // En INNEHÅLLSMÄSSIGT annan (och därmed annan SHA-256) PDF för
    // dubblett-testet, så den inte råkar krocka med dokumentet som skapas av
    // "godkänn-och-importera hämtar filen..."-testet ovan - båda körs mot
    // samma testBrfId. OBS: createTestPdfBuffer() är i praktiken
    // deterministisk (samma innehåll -> identiska bytes) i denna pdf-lib-
    // version, så två anrop till SAMMA funktion hade INTE räckt.
    testPdfBufferForDuplicateTest = await createTextlessPdfBuffer();

    const brf = await prisma.brf.create({
      data: {
        name: `Testfixtur Discovery-BRF ${Date.now()}`,
        organisationNumber: `TEST-DISC-${Date.now()}`,
        website: 'http://example-test-brf.invalid',
      },
    });
    testBrfId = brf.id;
  }, 30000);

  afterAll(async () => {
    const docs = await prisma.document.findMany({
      where: { brfId: testBrfId },
      select: { sourceId: true },
    });
    for (const d of docs) if (d.sourceId) cleanupSourceIds.push(d.sourceId);
    await prisma.brf.delete({ where: { id: testBrfId } }); // cascade: document_candidate, discovery_run, document, document_text
    if (cleanupSourceIds.length > 0) {
      await prisma.source.deleteMany({
        where: { id: { in: cleanupSourceIds } },
      });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  function buildService(
    providerResults: DiscoveryCandidateInput[],
    responsesByUrl: Map<
      string,
      { body: Buffer; contentType?: string }
    > = new Map(),
  ) {
    const provider = new FakeDiscoveryProvider(providerResults);
    const safeHttp = new FakeSafeHttpClient(
      responsesByUrl,
    ) as unknown as SafeHttpClient;
    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    const service = new DocumentDiscoveryService(
      prisma,
      documentsService,
      safeHttp,
      pdfIdentityInspector,
      [provider],
    );
    return { service, provider };
  }

  it('skapar DocumentCandidate-rader från providerns fynd och markerar körningen COMPLETED', async () => {
    const { service } = buildService([
      {
        url: 'http://example-test-brf.invalid/arsredovisning-2025.pdf',
        sourceDomain: 'example-test-brf.invalid',
        sourcePageUrl: 'http://example-test-brf.invalid/ekonomi',
        discoveredFileName: 'arsredovisning-2025.pdf',
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
        suggestedFiscalYear: 2025,
        title: 'Årsredovisning 2025',
        discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
        relevanceScore: 80,
        notes: 'testfynd',
      },
    ]);

    const run = await service.runDiscovery(testBrfId);
    expect(run.status).toBe('COMPLETED');
    expect(run.candidatesFound).toBe(1);

    const candidates = await service.listCandidates({ brfId: testBrfId });
    expect(candidates.total).toBe(1);
    expect(candidates.items[0].status).toBe('PENDING');
    expect(candidates.items[0].suggestedFiscalYear).toBe(2025);
  });

  it('är idempotent: samma BRF+URL uppdaterar metadata istället för att skapa en dubblett', async () => {
    const input: DiscoveryCandidateInput = {
      url: 'http://example-test-brf.invalid/idempotent.pdf',
      sourceDomain: 'example-test-brf.invalid',
      discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
      relevanceScore: 40,
    };
    const { service } = buildService([input]);

    await service.runDiscovery(testBrfId);
    const afterFirst = await service.listCandidates({
      brfId: testBrfId,
      status: 'PENDING',
    });
    const matchingAfterFirst = afterFirst.items.filter(
      (c) => c.url === input.url,
    );
    expect(matchingAfterFirst).toHaveLength(1);
    const firstDiscoveredAt = matchingAfterFirst[0].discoveredAt;

    await new Promise((r) => setTimeout(r, 5));
    await service.runDiscovery(testBrfId);
    const afterSecond = await service.listCandidates({
      brfId: testBrfId,
      status: 'PENDING',
    });
    const matchingAfterSecond = afterSecond.items.filter(
      (c) => c.url === input.url,
    );
    expect(matchingAfterSecond).toHaveLength(1); // fortfarande bara EN rad, ingen dubblett
    expect(
      new Date(matchingAfterSecond[0].discoveredAt).getTime(),
    ).toBeGreaterThan(new Date(firstDiscoveredAt).getTime());
  });

  it('en ny körning återställer INTE status på en kandidat som redan granskats av en människa', async () => {
    const input: DiscoveryCandidateInput = {
      url: 'http://example-test-brf.invalid/redan-granskad.pdf',
      sourceDomain: 'example-test-brf.invalid',
      discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
      relevanceScore: 20,
    };
    const { service } = buildService([input]);

    await service.runDiscovery(testBrfId);
    const [created] = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.filter((c) => c.url === input.url);
    await service.reject(created.id, undefined, 'irrelevant för piloten');

    await service.runDiscovery(testBrfId); // samma URL hittas igen
    const afterSecondRun = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === input.url);
    expect(afterSecondRun?.status).toBe('REJECTED'); // INTE tillbaka till PENDING
    expect(afterSecondRun?.notes).toContain('irrelevant för piloten');
  });

  it('godkänn-och-importera hämtar filen, återanvänder BRF-003:s dokumentpipeline och sätter status IMPORTED', async () => {
    const url = 'http://example-test-brf.invalid/godkann-import.pdf';
    const { service } = buildService(
      [
        {
          url,
          sourceDomain: 'example-test-brf.invalid',
          sourcePageUrl: 'http://example-test-brf.invalid/ekonomi',
          discoveredFileName: 'godkann-import.pdf',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2025,
          title: 'Testimport',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 90,
        },
      ],
      new Map([[url, { body: testPdfBuffer }]]),
    );

    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === url)!;

    const approved = await service.approveAndImport(candidate.id);
    expect(approved.status).toBe('IMPORTED');
    expect(approved.importedDocumentId).toBeTruthy();

    const document = await prisma.document.findUniqueOrThrow({
      where: { id: approved.importedDocumentId! },
      include: { source: true },
    });
    expect(document.brfId).toBe(testBrfId);
    expect(document.documentType).toBe('ANNUAL_REPORT');
    expect(document.fiscalYear).toBe(2025);
    expect(document.source?.type).toBe('WEBSITE');
    expect(document.source?.url).toBe(url); // exakt käll-URL bevarad för spårbarhet
    expect(document.status).toBe('TEXT_EXTRACTED'); // textextraktionen (BRF-003) kördes verkligen

    const textPages = await prisma.documentText.count({
      where: { documentId: document.id },
    });
    expect(textPages).toBeGreaterThan(0);
  });

  it('godkänn-och-importera av en kandidat vars fil redan finns (samma SHA-256) länkar till det befintliga dokumentet', async () => {
    // Ladda först upp exakt samma PDF-bytes manuellt (simulerar att någon
    // redan laddat upp den via BRF-003 innan discovery hittade den).
    const manual = await documentsService.uploadDocument(
      testBrfId,
      {
        fieldname: 'file',
        originalname: 'redan-uppladdad.pdf',
        encoding: '7bit',
        mimetype: 'application/pdf',
        size: testPdfBufferForDuplicateTest.length,
        buffer: testPdfBufferForDuplicateTest,
        destination: '',
        filename: '',
        path: '',
        stream: undefined as never,
      },
      { documentType: DocumentType.ANNUAL_REPORT, title: 'Manuellt uppladdad' },
    );

    const url = 'http://example-test-brf.invalid/dubblett-av-befintlig.pdf';
    const { service } = buildService(
      [
        {
          url,
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 50,
        },
      ],
      new Map([[url, { body: testPdfBufferForDuplicateTest }]]),
    );
    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === url)!;

    const approved = await service.approveAndImport(candidate.id);
    expect(approved.status).toBe('IMPORTED');
    // Länkad till det BEFINTLIGA dokumentet, inte ett nyskapat.
    expect(approved.importedDocumentId).toBe(manual.document.id);

    const documentCount = await prisma.document.count({
      where: { brfId: testBrfId, fileHash: manual.document.fileHash },
    });
    expect(documentCount).toBe(1); // fortfarande bara EN Document-rad för denna fil
  });

  it('godkänn-och-importera av en ogiltig "PDF" (fel magic bytes) sätter status FAILED och importerar inget', async () => {
    const url = 'http://example-test-brf.invalid/inte-en-pdf.pdf';
    const { service } = buildService(
      [
        {
          url,
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 30,
        },
      ],
      new Map([
        [url, { body: Buffer.from('<html>detta är inte en PDF</html>') }],
      ]),
    );
    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === url)!;

    await expect(service.approveAndImport(candidate.id)).rejects.toThrow();

    const afterFailure = await service.findOne(candidate.id);
    expect(afterFailure.status).toBe('FAILED');
    expect(afterFailure.importedDocumentId).toBeNull();
  });

  it('BRF-020A4 DEL 4: godkänn-och-importera accepterar application/octet-stream när magic bytes är en riktig PDF', async () => {
    const url =
      'http://example-test-brf.invalid/octet-stream-men-riktig-pdf.pdf';
    const uniquePdf = await createUniquePdfBuffer('octet-stream-test');
    const { service } = buildService(
      [
        {
          url,
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 60,
        },
      ],
      new Map([
        [url, { body: uniquePdf, contentType: 'application/octet-stream' }],
      ]),
    );
    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === url)!;

    const approved = await service.approveAndImport(candidate.id);
    expect(approved.status).toBe('IMPORTED');
    expect(approved.importedDocumentId).toBeTruthy();
  });

  it('BRF-020A4 DEL 5/7: godkänn-och-importera BLOCKERAS när källans robots.txt förbjuder dokumentsökvägen (t.ex. SBC-mönstret)', async () => {
    const origin = 'http://robots-blockerad.invalid';
    const url = `${origin}/scripts/php/download.php?id=1&file=abc`;
    const robotsTxt = ['User-agent: *', 'Disallow: /*'].join('\n');
    const { service } = buildService(
      [
        {
          url,
          sourceDomain: 'robots-blockerad.invalid',
          discoveryMethod: DiscoveryMethod.SBC,
          relevanceScore: 60,
        },
      ],
      new Map([
        [url, { body: testPdfBuffer }],
        [
          `${origin}/robots.txt`,
          { body: Buffer.from(robotsTxt), contentType: 'text/plain' },
        ],
      ]),
    );
    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === url)!;

    await expect(service.approveAndImport(candidate.id)).rejects.toThrow(
      /ROBOTS_DISALLOWED/,
    );

    const afterFailure = await service.findOne(candidate.id);
    expect(afterFailure.status).toBe('FAILED');
    expect(afterFailure.importedDocumentId).toBeNull();
    expect(afterFailure.notes).toContain('ROBOTS_DISALLOWED');

    // Ingen Document-rad ska ha skapats för denna kandidat.
    const documentCount = await prisma.document.count({
      where: { brfId: testBrfId, source: { url } },
    });
    expect(documentCount).toBe(0);
  });

  it('BRF-020A4 DEL 8/10: robots-blockering på en källa påverkar INTE en annan, tillåten källa', async () => {
    const allowedUrl = 'http://example-test-brf.invalid/tillaten-parallell.pdf';
    const uniquePdf = await createUniquePdfBuffer('tillaten-parallell-test');
    const { service } = buildService(
      [
        {
          url: allowedUrl,
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 60,
        },
      ],
      new Map([[allowedUrl, { body: uniquePdf }]]),
    );
    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === allowedUrl)!;

    const approved = await service.approveAndImport(candidate.id);
    expect(approved.status).toBe('IMPORTED');
  });

  it('avvisar en kandidat och sparar anledningen', async () => {
    const url = 'http://example-test-brf.invalid/avvisas.pdf';
    const { service } = buildService([
      {
        url,
        sourceDomain: 'example-test-brf.invalid',
        discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
        relevanceScore: 10,
      },
    ]);
    await service.runDiscovery(testBrfId);
    const candidate = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === url)!;

    const rejected = await service.reject(
      candidate.id,
      undefined,
      'fel dokumenttyp',
    );
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.notes).toContain('fel dokumenttyp');
    expect(rejected.reviewedAt).toBeTruthy();
  });

  it('kastar NotFoundException för en okänd kandidat-id', async () => {
    const { service } = buildService([]);
    await expect(service.findOne('finns-inte')).rejects.toThrow();
    await expect(service.reject('finns-inte')).rejects.toThrow();
    await expect(service.approveAndImport('finns-inte')).rejects.toThrow();
  });

  // BRF-004B: identitetsevidens och PDF-identitetskontroll. Egen BRF med ett
  // PÅHITTAT men Luhn-giltigt organisationsnummer (555566-9901 - INTE någon
  // riktig förenings nummer, för att aldrig kunna krocka med
  // unique-constrainten mot de 199 riktiga BRF:erna i dev-databasen). Den
  // delade testBrf ovan har medvetet ett icke-Luhn-format
  // ("TEST-DISC-<tid>") som aldrig matchar ett riktigt org.nr i PDF-text,
  // så dessa tester behöver en egen BRF-rad.
  describe('BRF-004B: identitetsevidens', () => {
    let identityBrfId: string;
    const identityOrgNumber = '555566-9901';
    const otherOrgNumber = '444455-7708'; // en ANNAN påhittad men giltig sekvens, för konfliktfallen

    beforeAll(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur Identity-BRF ${Date.now()}`,
          organisationNumber: null,
          website: 'http://example-identity-brf.invalid',
        },
      });
      identityBrfId = brf.id;
    });

    afterAll(async () => {
      await prisma.brf.delete({ where: { id: identityBrfId } });
    });

    async function buildIdentityPdf(text: string): Promise<Buffer> {
      const { PDFDocument, StandardFonts } = await import('pdf-lib');
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const page = doc.addPage([400, 400]);
      page.drawText(text, { x: 20, y: 360, size: 10, font, maxWidth: 360 });
      return Buffer.from(await doc.save());
    }

    it('org.nr i PDF:en ger identityConfidence VERY_HIGH och sparar strukturerad evidens', async () => {
      await prisma.brf.update({
        where: { id: identityBrfId },
        data: {
          organisationNumber: identityOrgNumber,
          name: 'Identitetstest VeryHigh',
        },
      });
      const url = 'http://example-identity-brf.invalid/arsredovisning-2025.pdf';
      const pdf = await buildIdentityPdf(
        `Identitetstest VeryHigh Arsredovisning 2025 Org.nr ${identityOrgNumber}`,
      );
      const { service } = buildService(
        [
          {
            url,
            sourceDomain: 'example-identity-brf.invalid',
            suggestedDocumentType: DocumentType.ANNUAL_REPORT,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 70,
          },
        ],
        new Map([[url, { body: pdf }]]),
      );

      await service.runDiscovery(identityBrfId);
      const candidate = (
        await service.listCandidates({ brfId: identityBrfId })
      ).items.find((c) => c.url === url)!;

      expect(candidate.identityConfidence).toBe('VERY_HIGH');
      const types = candidate.evidence.map((e) => e.type);
      expect(types).toContain('ORGANISATION_NUMBER_IN_DOCUMENT');

      await prisma.brf.update({
        where: { id: identityBrfId },
        data: { organisationNumber: null },
      });
    });

    it('ett ANNAT org.nr i PDF:en ger identityConfidence CONFLICT', async () => {
      await prisma.brf.update({
        where: { id: identityBrfId },
        data: {
          organisationNumber: identityOrgNumber,
          name: 'Identitetstest Conflict',
        },
      });
      const url = 'http://example-identity-brf.invalid/fel-brf.pdf';
      const pdf = await buildIdentityPdf(
        `Årsredovisning 2024. Organisationsnummer ${otherOrgNumber}.`,
      );
      const { service } = buildService(
        [
          {
            url,
            sourceDomain: 'example-identity-brf.invalid',
            suggestedDocumentType: DocumentType.ANNUAL_REPORT,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 40,
          },
        ],
        new Map([[url, { body: pdf }]]),
      );

      await service.runDiscovery(identityBrfId);
      const candidate = (
        await service.listCandidates({ brfId: identityBrfId })
      ).items.find((c) => c.url === url)!;

      expect(candidate.identityConfidence).toBe('CONFLICT');
      expect(
        candidate.evidence.some(
          (e) => e.type === 'ORGANISATION_NUMBER_CONFLICT',
        ),
      ).toBe(true);

      await prisma.brf.update({
        where: { id: identityBrfId },
        data: { organisationNumber: null },
      });
    });

    it('godkänn-och-importera fungerar fortfarande för en CONFLICT-flaggad kandidat (mänskligt beslut, ingen hård backend-spärr)', async () => {
      await prisma.brf.update({
        where: { id: identityBrfId },
        data: {
          organisationNumber: identityOrgNumber,
          name: 'Identitetstest ConflictApprove',
        },
      });
      const url = 'http://example-identity-brf.invalid/konflikt-godkann.pdf';
      const pdf = await buildIdentityPdf(
        `Organisationsnummer ${otherOrgNumber}.`,
      );
      const { service } = buildService(
        [
          {
            url,
            sourceDomain: 'example-identity-brf.invalid',
            suggestedDocumentType: DocumentType.ANNUAL_REPORT,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 40,
          },
        ],
        new Map([[url, { body: pdf }]]),
      );
      await service.runDiscovery(identityBrfId);
      const candidate = (
        await service.listCandidates({ brfId: identityBrfId })
      ).items.find((c) => c.url === url)!;
      expect(candidate.identityConfidence).toBe('CONFLICT');

      // Servern blockerar INTE godkännande av en CONFLICT-kandidat - den
      // mänskliga granskaren är den slutgiltiga spärren (se
      // document-discovery.service.ts). Frontend lägger till en extra
      // bekräftelsevy för just detta fall.
      const approved = await service.approveAndImport(candidate.id);
      expect(approved.status).toBe('IMPORTED');

      await prisma.brf.update({
        where: { id: identityBrfId },
        data: { organisationNumber: null },
      });
    });

    it('evidens uppdateras (skrivs om) vid en andra discovery-körning istället för att dubbleras', async () => {
      await prisma.brf.update({
        where: { id: identityBrfId },
        data: {
          organisationNumber: identityOrgNumber,
          name: 'Identitetstest Refresh',
        },
      });
      const url = 'http://example-identity-brf.invalid/refresh.pdf';
      const pdf = await buildIdentityPdf(
        `Identitetstest Refresh Årsredovisning 2025 Org.nr ${identityOrgNumber}`,
      );
      const { service } = buildService(
        [
          {
            url,
            sourceDomain: 'example-identity-brf.invalid',
            suggestedDocumentType: DocumentType.ANNUAL_REPORT,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 70,
          },
        ],
        new Map([[url, { body: pdf }]]),
      );

      await service.runDiscovery(identityBrfId);
      await service.runDiscovery(identityBrfId);

      const candidate = (
        await service.listCandidates({ brfId: identityBrfId })
      ).items.find((c) => c.url === url)!;
      const orgEvidenceCount = candidate.evidence.filter(
        (e) => e.type === 'ORGANISATION_NUMBER_IN_DOCUMENT',
      ).length;
      expect(orgEvidenceCount).toBe(1); // inte dubblerad efter andra körningen

      await prisma.brf.update({
        where: { id: identityBrfId },
        data: { organisationNumber: null },
      });
    });
  });
});
