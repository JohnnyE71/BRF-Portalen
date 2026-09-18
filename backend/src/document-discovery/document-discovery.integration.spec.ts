import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { ConflictException } from '@nestjs/common';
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
import {
  DiscoveryMethod,
  DocumentType,
  IdentityEvidenceType,
  Prisma,
} from '../../generated/prisma/client';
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
    // BRF-113 (§3/§11): `discoveredAt` är FÖRSTA observationen och bevaras -
    // en ny observation av samma BRF+URL uppdaterar `lastSeenAt`, aldrig
    // historiken. (Före BRF-113 skrevs discoveredAt över här.)
    expect(new Date(matchingAfterSecond[0].discoveredAt).getTime()).toBe(
      new Date(firstDiscoveredAt).getTime(),
    );
    const row = await prisma.documentCandidate.findFirst({
      where: { brfId: testBrfId, url: input.url },
      select: { lastSeenAt: true, discoveredAt: true },
    });
    expect(row?.lastSeenAt).not.toBeNull();
    expect(row!.lastSeenAt!.getTime()).toBeGreaterThanOrEqual(
      row!.discoveredAt.getTime(),
    );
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

  it('BRF-064 DEL 1-5: TVÅ OLIKA kandidat-URL:er (samma BRF, byte-identiskt innehåll) importeras BÅDA utan fel och delar samma Document - verkligt fynd (Riksbyggen Brf Mölndalshus nr 3, BRF-063: databasens unikhetsfel på DocumentCandidate.importedDocumentId)', async () => {
    const sharedContent = await createUniquePdfBuffer(
      'brf-064-dedup-samma-brf',
    );
    const urlA = 'http://example-test-brf.invalid/arsredovisning-2020.pdf';
    const urlB =
      'http://example-test-brf.invalid/arsredovisning-2020-alt-lank.pdf';
    const { service } = buildService(
      [
        {
          url: urlA,
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 70,
        },
        {
          url: urlB,
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 65,
        },
      ],
      new Map([
        [urlA, { body: sharedContent }],
        [urlB, { body: sharedContent }],
      ]),
    );
    await service.runDiscovery(testBrfId);
    const candidateA = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === urlA)!;
    const candidateB = (
      await service.listCandidates({ brfId: testBrfId })
    ).items.find((c) => c.url === urlB)!;

    const approvedA = await service.approveAndImport(candidateA.id);
    expect(approvedA.status).toBe('IMPORTED');

    // Detta är den exakta operationen som tidigare kastade ett obehandlat
    // Prisma-unikhetsfel (P2002 på document_candidate_imported_document_id_key)
    // - ska nu lyckas utan undantag.
    const approvedB = await service.approveAndImport(candidateB.id);
    expect(approvedB.status).toBe('IMPORTED');

    // Båda kandidaterna delar SAMMA Document - ingen duplicerad rad.
    expect(approvedB.importedDocumentId).toBe(approvedA.importedDocumentId);
    const documentCount = await prisma.document.count({
      where: { brfId: testBrfId, id: approvedA.importedDocumentId! },
    });
    expect(documentCount).toBe(1);

    // Proveniens: den andra kandidatens egen URL/dedup-relation är fortfarande
    // synlig i dess notes, inte förlorad.
    expect(approvedB.notes).toContain('Deduplicerad vid import');
    expect(approvedB.notes).toContain(urlB);
  });

  it('BRF-064 DEL 2: samma byte-identiska innehåll för OLIKA BRF:er länkas ALDRIG samman automatiskt', async () => {
    const otherBrf = await prisma.brf.create({
      data: {
        name: `Testfixtur BRF-064-korsBRF ${Date.now()}`,
        organisationNumber: `TEST-BRF064-${Date.now()}`,
        website: 'http://example-other-brf.invalid',
      },
    });
    try {
      const sharedContent = await createUniquePdfBuffer(
        'brf-064-dedup-olika-brf',
      );
      const urlThisBrf = 'http://example-test-brf.invalid/gemensam-mall.pdf';
      const urlOtherBrf = 'http://example-other-brf.invalid/gemensam-mall.pdf';

      const { service: serviceThis } = buildService(
        [
          {
            url: urlThisBrf,
            sourceDomain: 'example-test-brf.invalid',
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 50,
          },
        ],
        new Map([[urlThisBrf, { body: sharedContent }]]),
      );
      await serviceThis.runDiscovery(testBrfId);
      const candidateThis = (
        await serviceThis.listCandidates({ brfId: testBrfId })
      ).items.find((c) => c.url === urlThisBrf)!;
      const approvedThis = await serviceThis.approveAndImport(candidateThis.id);
      expect(approvedThis.status).toBe('IMPORTED');

      const { service: serviceOther } = buildService(
        [
          {
            url: urlOtherBrf,
            sourceDomain: 'example-other-brf.invalid',
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 50,
          },
        ],
        new Map([[urlOtherBrf, { body: sharedContent }]]),
      );
      await serviceOther.runDiscovery(otherBrf.id);
      const candidateOther = (
        await serviceOther.listCandidates({ brfId: otherBrf.id })
      ).items.find((c) => c.url === urlOtherBrf)!;
      const approvedOther = await serviceOther.approveAndImport(
        candidateOther.id,
      );
      expect(approvedOther.status).toBe('IMPORTED');

      // Två SEPARATA Document-rader (en per BRF) - ALDRIG korslänkade bara
      // för att innehållet råkar vara byte-identiskt.
      expect(approvedOther.importedDocumentId).not.toBe(
        approvedThis.importedDocumentId,
      );
      const docThis = await prisma.document.findUniqueOrThrow({
        where: { id: approvedThis.importedDocumentId! },
      });
      const docOther = await prisma.document.findUniqueOrThrow({
        where: { id: approvedOther.importedDocumentId! },
      });
      expect(docThis.brfId).toBe(testBrfId);
      expect(docOther.brfId).toBe(otherBrf.id);
      expect(docThis.fileHash).toBe(docOther.fileHash); // bekräftar att det verkligen var samma innehåll
    } finally {
      const docs = await prisma.document.findMany({
        where: { brfId: otherBrf.id },
        select: { sourceId: true },
      });
      await prisma.brf.delete({ where: { id: otherBrf.id } }); // cascade: document_candidate, discovery_run, document, document_text
      const sourceIds = docs
        .map((d) => d.sourceId)
        .filter((id): id is string => !!id);
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    }
  });

  it('BRF-064 DEL 3: två SAMTIDIGA createDocumentFromBuffer-anrop för samma BRF+innehåll racear säkert - exakt EN Document skapas, ingen obehandlad databasexception', async () => {
    const sharedContent = await createUniquePdfBuffer('brf-064-race-samtidig');
    const source = {
      type: 'WEBSITE' as const,
      url: 'http://example-test-brf.invalid/race-test.pdf',
      description: 'BRF-064 DEL 3: racetest',
    };

    // Promise.all - båda anropen startar sina findUnique-kontroller innan
    // någon av dem hunnit skriva sitt document.create() - exakt det
    // TOCTOU-fönster DEL 3 varnar för.
    const [resultA, resultB] = await Promise.allSettled([
      documentsService.createDocumentFromBuffer({
        brfId: testBrfId,
        buffer: sharedContent,
        originalFileName: 'race-a.pdf',
        mimeType: 'application/pdf',
        documentType: DocumentType.OTHER,
        title: 'Race A',
        source,
      }),
      documentsService.createDocumentFromBuffer({
        brfId: testBrfId,
        buffer: sharedContent,
        originalFileName: 'race-b.pdf',
        mimeType: 'application/pdf',
        documentType: DocumentType.OTHER,
        title: 'Race B',
        source,
      }),
    ]);

    // En "vinner" (fulfilled, skapar dokumentet), en "förlorar" racet men
    // ska INTE krascha med ett obehandlat P2002 - antingen fulfilled (via
    // ConflictException-fångst någonstans uppströms) eller en HANTERAD,
    // avsiktlig ConflictException (aldrig ett rått Prisma-fel).
    const outcomes = [resultA, resultB];
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toBeInstanceOf(ConflictException);
        const response = (
          outcome.reason as ConflictException
        ).getResponse() as { existingDocumentId?: string; code?: string };
        expect(response.code).toBe('DUPLICATE_IN_BRF');
        expect(response.existingDocumentId).toBeTruthy();
      }
    }

    const fileHash = crypto
      .createHash('sha256')
      .update(sharedContent)
      .digest('hex');
    const documentCount = await prisma.document.count({
      where: { brfId: testBrfId, fileHash },
    });
    expect(documentCount).toBe(1); // exakt EN Document, oavsett vem som "vann"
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

  // BRF-031: upsertCandidate()/addManualCandidate() skrev tidigare
  // kandidatraden (inkl. identityConfidence) och dess evidensrader i TVÅ
  // separata, icke-transaktionella Prisma-anrop - en krasch/timeout mellan
  // dem kunde lämna en HIGH/VERY_HIGH-klassad kandidat helt utan evidens
  // (bekräftat i BRF-030: ~9 sådana rader hittades i produktionsdata). Båda
  // metoderna skriver nu candidate-upsert + evidens i samma
  // `prisma.$transaction`. Dessa tester låser fast den garantin.
  describe('BRF-031: atomisk kandidat- och evidensskrivning', () => {
    let atomicityBrfId: string;
    // BRF-031: org.nr-EXTRAKTIONEN ur fri PDF-text (findOrgNumbersInText,
    // org-number-match.ts) Luhn-validerar först - ett godtyckligt 10-
    // siffrigt tal (t.ex. "556677-8802") passerar INTE och ger då aldrig
    // ORGANISATION_NUMBER_IN_DOCUMENT-evidens oavsett om det matchar BRF:ens
    // eget nummer. Måste vara ett äkta Luhn-giltigt org.nr, precis som
    // search-discovery-pipeline.service.integration.spec.ts redan gör.
    function buildValidOrgNumber(base9Digits: string): string {
      let sum = 0;
      for (let i = 0; i < 9; i++) {
        let d = Number(base9Digits[i]);
        if (i % 2 === 0) {
          d *= 2;
          if (d > 9) d -= 9;
        }
        sum += d;
      }
      const checkDigit = (10 - (sum % 10)) % 10;
      const full = `${base9Digits}${checkDigit}`;
      return `${full.slice(0, 6)}-${full.slice(6)}`;
    }
    const atomicityOrgNumber = buildValidOrgNumber('769699001');

    beforeAll(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur Atomicitet-BRF ${Date.now()}`,
          organisationNumber: atomicityOrgNumber,
          website: 'http://example-atomicity-brf.invalid',
        },
      });
      atomicityBrfId = brf.id;
    });

    afterAll(async () => {
      await prisma.brf.delete({ where: { id: atomicityBrfId } });
    });

    async function buildIdentityPdf(text: string): Promise<Buffer> {
      const { PDFDocument, StandardFonts } = await import('pdf-lib');
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const page = doc.addPage([400, 400]);
      page.drawText(text, { x: 20, y: 360, size: 10, font, maxWidth: 360 });
      return Buffer.from(await doc.save());
    }

    /**
     * En prisma-liknande wrapper vars `$transaction` tamperar med den
     * mottagna transaktionsklienten så att `documentCandidateEvidence.
     * createMany` alltid kastar - simulerar exakt den krasch mellan
     * candidate-upsert och evidensskrivning som orsakade BRF-030-fyndet.
     * Prismas `$transaction` rullar då automatiskt tillbaka HELA
     * transaktionen, inklusive candidate-upserten - det är precis denna
     * garanti testet verifierar.
     */
    type TxClient = Prisma.TransactionClient;

    function tamperEvidenceWrite(tx: TxClient): TxClient {
      const realEvidence = tx.documentCandidateEvidence;
      const tamperedEvidence = {
        ...realEvidence,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- Prismas delegattyper går inte att uttrycka exakt här; testet verifierar bara att metoden anropas.
        deleteMany: realEvidence.deleteMany.bind(realEvidence),
        createMany: (): never => {
          throw new Error('BRF-031-test: simulerat evidensskrivningsfel');
        },
      } as TxClient['documentCandidateEvidence'];
      return { ...tx, documentCandidateEvidence: tamperedEvidence };
    }

    function withFailingEvidenceWrite(
      realPrisma: PrismaService,
    ): PrismaService {
      const tamperedTransaction = ((fn: (tx: TxClient) => Promise<unknown>) =>
        realPrisma.$transaction((tx) =>
          fn(tamperEvidenceWrite(tx)),
        )) as PrismaService['$transaction'];

      const prototypeClone = Object.create(
        Object.getPrototypeOf(realPrisma) as object,
      ) as PrismaService;
      return Object.assign(prototypeClone, realPrisma, {
        $transaction: tamperedTransaction,
      });
    }

    it('A: en lyckad discovery skriver kandidat OCH evidens tillsammans - aldrig den ena utan den andra', async () => {
      const url = 'http://example-atomicity-brf.invalid/ok.pdf';
      const pdf = await buildIdentityPdf(
        `Atomicitetstest Arsredovisning 2025 Org.nr ${atomicityOrgNumber}`,
      );
      const { service } = buildService(
        [
          {
            url,
            sourceDomain: 'example-atomicity-brf.invalid',
            suggestedDocumentType: DocumentType.ANNUAL_REPORT,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 70,
          },
        ],
        new Map([[url, { body: pdf }]]),
      );

      await service.runDiscovery(atomicityBrfId);
      const candidate = (
        await service.listCandidates({ brfId: atomicityBrfId })
      ).items.find((c) => c.url === url)!;

      expect(candidate.identityConfidence).toBe('VERY_HIGH');
      expect(candidate.evidence.length).toBeGreaterThan(0);
    });

    it('B: om evidensskrivningen misslyckas lämnas INGEN kandidatrad kvar (transaktionen rullas tillbaka helt)', async () => {
      const url = 'http://example-atomicity-brf.invalid/kraschar.pdf';
      const pdf = await buildIdentityPdf(
        `Atomicitetstest Kraschfall Arsredovisning 2025 Org.nr ${atomicityOrgNumber}`,
      );
      const provider = new FakeDiscoveryProvider([
        {
          url,
          sourceDomain: 'example-atomicity-brf.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 70,
        },
      ]);
      const safeHttp = new FakeSafeHttpClient(
        new Map([[url, { body: pdf }]]),
      ) as unknown as SafeHttpClient;
      const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
      const failingService = new DocumentDiscoveryService(
        withFailingEvidenceWrite(prisma),
        documentsService,
        safeHttp,
        pdfIdentityInspector,
        [provider],
      );

      await expect(failingService.runDiscovery(atomicityBrfId)).rejects.toThrow(
        'BRF-031-test: simulerat evidensskrivningsfel',
      );

      const found = await prisma.documentCandidate.findUnique({
        where: { brfId_url: { brfId: atomicityBrfId, url } },
      });
      // Ingen halvfärdig HIGH/VERY_HIGH-kandidat utan evidens ska finnas kvar.
      expect(found).toBeNull();
    });

    it('C: en andra körning (retry) efter ett tidigare lyckat fynd skapar inte dubbla evidensrader', async () => {
      const url = 'http://example-atomicity-brf.invalid/retry.pdf';
      const pdf = await buildIdentityPdf(
        `Atomicitetstest Retry Arsredovisning 2024 Org.nr ${atomicityOrgNumber}`,
      );
      const { service } = buildService(
        [
          {
            url,
            sourceDomain: 'example-atomicity-brf.invalid',
            suggestedDocumentType: DocumentType.ANNUAL_REPORT,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: 70,
          },
        ],
        new Map([[url, { body: pdf }]]),
      );

      await service.runDiscovery(atomicityBrfId);
      await service.runDiscovery(atomicityBrfId);

      const candidate = (
        await service.listCandidates({ brfId: atomicityBrfId })
      ).items.find((c) => c.url === url)!;
      const orgEvidenceCount = candidate.evidence.filter(
        (e) => e.type === 'ORGANISATION_NUMBER_IN_DOCUMENT',
      ).length;
      expect(orgEvidenceCount).toBe(1);
    });

    it('D: @@unique([brfId, url]) fortsätter förhindra dubblettkandidater efter transaktionsändringen', async () => {
      const url = 'http://example-atomicity-brf.invalid/dedup.pdf';
      const input: DiscoveryCandidateInput = {
        url,
        sourceDomain: 'example-atomicity-brf.invalid',
        discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
        relevanceScore: 30,
      };
      const { service } = buildService([input]);

      await service.runDiscovery(atomicityBrfId);
      await service.runDiscovery(atomicityBrfId);

      const all = await prisma.documentCandidate.findMany({
        where: { brfId: atomicityBrfId, url },
      });
      expect(all).toHaveLength(1);
    });

    it('E: en kandidat utan stark identitetsevidens tillåts fortsatt skapas med LOW confidence och 0 evidensrader', async () => {
      const url = 'http://example-atomicity-brf.invalid/svag-identitet.pdf';
      const input: DiscoveryCandidateInput = {
        url,
        sourceDomain: 'example-atomicity-brf.invalid',
        // Inget suggestedDocumentType => ingen PDF-inspektion görs alls,
        // ingen sidevidens heller (avsiktligt "svagt" fynd).
        discoveryMethod: DiscoveryMethod.SEARCH,
        relevanceScore: 10,
      };
      const { service } = buildService([input]);

      await service.runDiscovery(atomicityBrfId);
      const candidate = (
        await service.listCandidates({ brfId: atomicityBrfId })
      ).items.find((c) => c.url === url)!;

      expect(candidate.identityConfidence).toBe('LOW');
      expect(candidate.evidence).toHaveLength(0);
      expect(candidate.status).toBe('PENDING'); // skapas ändå, väntar på granskning
    });
  });

  describe('BRF-032: reconcileCandidateEvidence (riktad reparation av befintlig kandidat)', () => {
    let reconcileBrfId: string;

    beforeAll(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur Reconcile-BRF ${Date.now()}`,
          organisationNumber: `TEST-RECONCILE-${Date.now()}`,
          website: 'http://example-reconcile-brf.invalid',
        },
      });
      reconcileBrfId = brf.id;
    });

    afterAll(async () => {
      await prisma.brf.delete({ where: { id: reconcileBrfId } });
    });

    it('skriver om evidens och räknar om confidence, utan att röra url/status/notes/suggestedDocumentType/suggestedFiscalYear', async () => {
      const { service } = buildService([]);
      const url = 'http://example-reconcile-brf.invalid/rapport.pdf';
      const seeded = await prisma.documentCandidate.create({
        data: {
          brfId: reconcileBrfId,
          url,
          sourceDomain: 'example-reconcile-brf.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: 2024,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          status: 'PENDING',
          notes: 'Ursprunglig discovery-notering - ska bevaras.',
          identityConfidence: 'HIGH',
        },
      });

      const updated = await service.reconcileCandidateEvidence(seeded.id, [
        { type: IdentityEvidenceType.OFFICIAL_BRF_DOMAIN },
        { type: IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT },
        {
          type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
          detail: 'ANNUAL_REPORT',
        },
      ]);

      expect(updated.identityConfidence).toBe('HIGH');
      expect(updated.url).toBe(url);
      expect(updated.status).toBe('PENDING');
      expect(updated.notes).toBe(
        'Ursprunglig discovery-notering - ska bevaras.',
      );
      expect(updated.suggestedDocumentType).toBe('ANNUAL_REPORT');
      expect(updated.suggestedFiscalYear).toBe(2024);
    });

    it('nedgraderar confidence till LOW och tömmer evidensraderna när ny evidens är tom (t.ex. EJ HÄMTBAR)', async () => {
      const { service } = buildService([]);
      const seeded = await prisma.documentCandidate.create({
        data: {
          brfId: reconcileBrfId,
          url: 'http://example-reconcile-brf.invalid/ej-hamtbar.pdf',
          sourceDomain: 'example-reconcile-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          status: 'PENDING',
          identityConfidence: 'VERY_HIGH',
        },
      });
      await prisma.documentCandidateEvidence.create({
        data: {
          candidateId: seeded.id,
          type: IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
        },
      });

      const updated = await service.reconcileCandidateEvidence(seeded.id, []);

      expect(updated.identityConfidence).toBe('LOW');
      expect(updated.evidence).toHaveLength(0);
    });
  });

  describe('BRF-095: runDiscoveryScoped() begränsar körningen till EN explicit providerlista', () => {
    it('anropar ENDAST de providers som skickas in - aldrig this.providers i sin helhet (t.ex. ingen Search-fallback för en website-only-pilot)', async () => {
      const websiteProvider = new FakeDiscoveryProvider([
        {
          url: 'http://example-test-brf.invalid/095-website-only.pdf',
          sourceDomain: 'example-test-brf.invalid',
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          relevanceScore: 50,
        },
      ]);
      const searchProvider = new FakeDiscoveryProvider([]);
      (searchProvider as { method: DiscoveryMethod }).method =
        DiscoveryMethod.SEARCH;

      const safeHttp = new FakeSafeHttpClient(
        new Map(),
      ) as unknown as SafeHttpClient;
      const service = new DocumentDiscoveryService(
        prisma,
        documentsService,
        safeHttp,
        new PdfIdentityInspector(safeHttp),
        // BÅDA registrerade på servicen (som i produktion), men
        // runDiscoveryScoped() nedan skickar bara EN av dem.
        [websiteProvider, searchProvider],
      );

      const run = await service.runDiscoveryScoped(testBrfId, [
        websiteProvider,
      ]);

      expect(run.status).toBe('COMPLETED');
      expect(websiteProvider.callCount).toBe(1);
      expect(searchProvider.callCount).toBe(0);

      const candidate = await prisma.documentCandidate.findUnique({
        where: {
          brfId_url: {
            brfId: testBrfId,
            url: 'http://example-test-brf.invalid/095-website-only.pdf',
          },
        },
      });
      expect(candidate).not.toBeNull();
    });

    it('runDiscovery() (oskopad) är oförändrad - anropar fortsatt SAMTLIGA registrerade providers', async () => {
      const providerA = new FakeDiscoveryProvider([]);
      const providerB = new FakeDiscoveryProvider([]);
      (providerB as { method: DiscoveryMethod }).method =
        DiscoveryMethod.SEARCH;
      const safeHttp = new FakeSafeHttpClient(
        new Map(),
      ) as unknown as SafeHttpClient;
      const service = new DocumentDiscoveryService(
        prisma,
        documentsService,
        safeHttp,
        new PdfIdentityInspector(safeHttp),
        [providerA, providerB],
      );

      await service.runDiscovery(testBrfId);

      expect(providerA.callCount).toBe(1);
      expect(providerB.callCount).toBe(1);
    });
  });

  describe('BRF-097 — rullande sexårsfönster (approveAndImport, kandidatvägen)', () => {
    // Egen, dedikerad BRF-fixtur (BRF-092-mönstret) - dessa tester skapar
    // egna DocumentCandidate/Document-rader och delar inte testBrfId med
    // filens övriga tester.
    let policyBrfId: string;
    const CURRENT_YEAR = new Date().getFullYear();
    const TOO_OLD_YEAR = CURRENT_YEAR - 7; // deterministiskt för gammalt oavsett kalenderår

    beforeAll(async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-097-discovery ${Date.now()}`,
          organisationNumber: `TEST-097D-${Date.now()}`,
          website: 'http://example-097-brf.invalid',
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
      await prisma.brf.delete({ where: { id: policyBrfId } }); // cascade: document_candidate, document, document_text
      if (sourceIds.length > 0) {
        await prisma.source.deleteMany({ where: { id: { in: sourceIds } } });
      }
    });

    it('avvisar en TOO_OLD-kandidat INNAN robots.txt-kontroll/PDF-hämtning - DEL 6/21 tidig avvisning, 0 nätverksanrop', async () => {
      // Medvetet EN TOM svarskarta - om koden ändå försökte hämta robots.txt
      // eller PDF:en hade FakeSafeHttpClient kastat "inget svar
      // konfigurerat", INTE vår TOO_OLD-markör - att testet ser exakt
      // TOO_OLD-felet är alltså i sig beviset på att inget nätverksanrop
      // någonsin gjordes.
      const { service } = buildService([]);
      const candidate = await prisma.documentCandidate.create({
        data: {
          brfId: policyBrfId,
          url: 'http://example-097-brf.invalid/too-old-early.pdf',
          sourceDomain: 'example-097-brf.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: TOO_OLD_YEAR,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          status: 'PENDING',
          identityConfidence: 'HIGH',
        },
      });

      await expect(service.approveAndImport(candidate.id)).rejects.toThrow(
        /ANNUAL_REPORT_TOO_OLD/,
      );

      const updated = await prisma.documentCandidate.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      expect(updated.status).toBe('FAILED');
      expect(updated.notes).toContain('ANNUAL_REPORT_TOO_OLD');
      expect(updated.importedDocumentId).toBeNull();

      // DEL 29: TOO_OLD ska ge Document +0/DocumentText +0/permanent PDF +0.
      const docCount = await prisma.document.count({
        where: { brfId: policyBrfId },
      });
      expect(docCount).toBe(0);
      const textCount = await prisma.documentText.count({
        where: { document: { brfId: policyBrfId } },
      });
      expect(textCount).toBe(0);
    });

    it('blockerar INTE en kandidat med UNKNOWN_YEAR (suggestedFiscalYear saknas) - DEL 5/30, importen fortsätter normalt', async () => {
      const url = 'http://example-097-brf.invalid/unknown-year.pdf';
      const buffer = await createUniquePdfBuffer('097-unknown-year');
      const { service } = buildService([], new Map([[url, { body: buffer }]]));
      const candidate = await prisma.documentCandidate.create({
        data: {
          brfId: policyBrfId,
          url,
          sourceDomain: 'example-097-brf.invalid',
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: null,
          discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
          status: 'PENDING',
          identityConfidence: 'HIGH',
        },
      });

      const approved = await service.approveAndImport(candidate.id);
      expect(approved.status).toBe('IMPORTED');
      expect(approved.importedDocumentId).not.toBeNull();
    });
  });
});
