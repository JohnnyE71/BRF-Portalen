import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { DocumentsService } from '../documents/documents.service';
import { DocumentDiscoveryService } from './document-discovery.service';
import { SafeHttpClient } from './safe-fetch/safe-http-client';
import { PdfIdentityInspector } from './providers/pdf-identity-inspector';

/**
 * BRF-053: en INNEHÅLLSMÄSSIGT unik PDF per kandidat, annars kolliderar
 * approveAndImport()s SHA-256-dedup mellan olika testkandidater (samma
 * mönster som document-discovery.integration.spec.ts:s
 * createUniquePdfBuffer).
 */
async function createUniquePdfBuffer(marker: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([300, 300]);
  page.drawText(`Unik testfixtur (batch-import): ${marker}`, {
    x: 20,
    y: 260,
    size: 12,
    font,
  });
  return Buffer.from(await doc.save());
}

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
      // Robots.txt-kontrollen (isUrlAllowedByRobots) FAILAR ÖPPET (return
      // true) om dess eget fetch-anrop kastar - samma verifierade beteende
      // som document-discovery.integration.spec.ts redan bygger på (ingen
      // robots.txt konfigurerad i de flesta av dessa tester).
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

async function waitForBatchTerminalStatus(
  service: DocumentDiscoveryService,
  runId: string,
  timeoutMs = 15000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await service.getBatchImportRun(runId);
    if (run.status === 'COMPLETED' || run.status === 'FAILED') return run;
    if (Date.now() > deadline) {
      throw new Error(
        `Timeout: run ${runId} nådde inte ett slutstatus inom ${timeoutMs}ms (senast: ${run.status}).`,
      );
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('BRF-053: batch-import av DocumentCandidate med jobbstatus/progress (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let storage: LocalFilesystemStorageProvider;
  let documentsService: DocumentsService;
  let tempStorageDir: string;
  let testBrfIdA: string;
  let testBrfIdB: string;
  const createdRunIds: string[] = [];
  const cleanupSourceIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-053-batch-import-'),
    );
    storage = new LocalFilesystemStorageProvider(tempStorageDir);
    const textExtraction = new TextExtractionService(prisma, storage);
    documentsService = new DocumentsService(prisma, storage, textExtraction);

    const [brfA, brfB] = await Promise.all([
      prisma.brf.create({
        data: {
          name: `Testfixtur BRF-053 A ${Date.now()}`,
          organisationNumber: `TEST-053A-${Date.now()}`,
        },
      }),
      prisma.brf.create({
        data: {
          name: `Testfixtur BRF-053 B ${Date.now()}`,
          organisationNumber: `TEST-053B-${Date.now()}`,
        },
      }),
    ]);
    testBrfIdA = brfA.id;
    testBrfIdB = brfB.id;
  }, 30000);

  afterAll(async () => {
    if (createdRunIds.length > 0) {
      await prisma.documentImportBatchRun.deleteMany({
        where: { id: { in: createdRunIds } },
      });
    }
    for (const brfId of [testBrfIdA, testBrfIdB]) {
      const docs = await prisma.document.findMany({
        where: { brfId },
        select: { sourceId: true },
      });
      for (const d of docs) if (d.sourceId) cleanupSourceIds.push(d.sourceId);
      await prisma.brf.delete({ where: { id: brfId } }); // cascade: document_candidate, document, document_text
    }
    if (cleanupSourceIds.length > 0) {
      await prisma.source.deleteMany({
        where: { id: { in: cleanupSourceIds } },
      });
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  function buildService(
    responsesByUrl: Map<
      string,
      { body: Buffer; contentType?: string }
    > = new Map(),
  ) {
    const safeHttp = new FakeSafeHttpClient(
      responsesByUrl,
    ) as unknown as SafeHttpClient;
    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    return new DocumentDiscoveryService(
      prisma,
      documentsService,
      safeHttp,
      pdfIdentityInspector,
      [],
    );
  }

  async function createPendingCandidate(brfId: string, urlSuffix: string) {
    const url = `http://example-053.invalid/${urlSuffix}`;
    const candidate = await prisma.documentCandidate.create({
      data: {
        brfId,
        url,
        sourceDomain: 'example-053.invalid',
        discoveryMethod: 'MANUAL',
        suggestedDocumentType: 'ANNUAL_REPORT',
        suggestedFiscalYear: 2025,
        title: `Årsredovisning ${urlSuffix}`,
      },
    });
    return { candidate, url };
  }

  it('A/B/C/D/E: run skapas, går PENDING → RUNNING → COMPLETED med korrekt currentStep/totalSteps/stepName', async () => {
    const { candidate, url } = await createPendingCandidate(
      testBrfIdA,
      'a-enkel',
    );
    const pdf = await createUniquePdfBuffer('a-enkel');
    const service = buildService(new Map([[url, { body: pdf }]]));

    const { runId } = await service.startBatchImport([candidate.id]);
    createdRunIds.push(runId);
    expect(runId).toBeTruthy();

    const run = await waitForBatchTerminalStatus(service, runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.totalSteps).toBe(3);
    expect(run.currentStep).toBe(3);
    expect(run.stepName).toBe('Slutför');
  });

  it('F/G: processedItems och totalItems är verkliga räknare, inte en uppskattning', async () => {
    const c1 = await createPendingCandidate(testBrfIdA, 'fg-1');
    const c2 = await createPendingCandidate(testBrfIdA, 'fg-2');
    const pdf1 = await createUniquePdfBuffer('fg-1');
    const pdf2 = await createUniquePdfBuffer('fg-2');
    const service = buildService(
      new Map([
        [c1.url, { body: pdf1 }],
        [c2.url, { body: pdf2 }],
      ]),
    );

    const { runId } = await service.startBatchImport([
      c1.candidate.id,
      c2.candidate.id,
    ]);
    createdRunIds.push(runId);
    const run = await waitForBatchTerminalStatus(service, runId);

    expect(run.totalItems).toBe(2);
    expect(run.processedItems).toBe(2);
    expect(run.failedItems).toBe(0);
  });

  it('I/J: stegbyten loggas i stepHistory med label/detail/status/completedAt', async () => {
    const { candidate, url } = await createPendingCandidate(
      testBrfIdA,
      'ij-historik',
    );
    const pdf = await createUniquePdfBuffer('ij-historik');
    const service = buildService(new Map([[url, { body: pdf }]]));

    const { runId } = await service.startBatchImport([candidate.id]);
    createdRunIds.push(runId);
    const run = await waitForBatchTerminalStatus(service, runId);

    expect(run.stepHistory.length).toBeGreaterThanOrEqual(3);
    expect(run.stepHistory.map((h) => h.step)).toEqual([1, 2, 3]);
    expect(
      run.stepHistory.every((h) => h.status === 'DONE' && h.completedAt),
    ).toBe(true);
    expect(run.stepHistory[1].detail).toContain('1/1 lyckades');
  });

  it('K/M: partial failure - COMPLETED + failedItems, ALDRIG ett nytt statusvärde, och en misslyckad kandidat stoppar inte de andra', async () => {
    const ok = await createPendingCandidate(testBrfIdA, 'partial-ok');
    const bad = await createPendingCandidate(testBrfIdA, 'partial-bad'); // inget SafeHttpClient-svar konfigurerat för denna URL -> FAILED
    const pdf = await createUniquePdfBuffer('partial-ok');
    const service = buildService(new Map([[ok.url, { body: pdf }]]));

    const { runId } = await service.startBatchImport([
      ok.candidate.id,
      bad.candidate.id,
    ]);
    createdRunIds.push(runId);
    const run = await waitForBatchTerminalStatus(service, runId);

    expect(run.status).toBe('COMPLETED'); // INTE ett FAILED-helt-jobb bara för att ett item misslyckades
    expect(run.totalItems).toBe(2);
    expect(run.processedItems).toBe(2);
    expect(run.failedItems).toBe(1);

    const okResult = run.candidates.find((c) => c.id === ok.candidate.id)!;
    const badResult = run.candidates.find((c) => c.id === bad.candidate.id)!;
    expect(okResult.status).toBe('IMPORTED');
    expect(badResult.status).toBe('FAILED');
    expect(badResult.notes).toContain('Import misslyckades');
  });

  it('L: orphan recovery vid uppstart - en RUNNING/PENDING-rad kvarlämnad av en avbruten process markeras FAILED, inte kvar för evigt', async () => {
    const orphan = await prisma.documentImportBatchRun.create({
      data: {
        candidateIds: ['finns-inte'],
        status: 'RUNNING',
        totalItems: 1,
        totalSteps: 3,
        currentStep: 2,
      },
    });
    createdRunIds.push(orphan.id);

    const service = buildService();
    await service.onModuleInit();

    const after = await prisma.documentImportBatchRun.findUniqueOrThrow({
      where: { id: orphan.id },
    });
    expect(after.status).toBe('FAILED');
    expect(after.errorMessage).toContain('serveromstart');
    expect(after.completedAt).not.toBeNull();
  });

  it('BRF-075 DEL 5/20/#10: orphan recovery vid uppstart gäller nu ÄVEN DiscoveryRun (tidigare helt saknad) - en RUNNING-rad kvarlämnad av en avbruten process markeras FAILED, inte kvar för evigt', async () => {
    const orphanRun = await prisma.discoveryRun.create({
      data: { brfId: testBrfIdA, status: 'RUNNING' },
    });

    const service = buildService();
    await service.onModuleInit();

    const after = await prisma.discoveryRun.findUniqueOrThrow({
      where: { id: orphanRun.id },
    });
    expect(after.status).toBe('FAILED');
    expect(after.errorMessage).toContain('serveromstart');
    expect(after.completedAt).not.toBeNull();
  });

  it('BRF-075 DEL 5/20/#10: orphan recovery rör ALDRIG en redan COMPLETED/FAILED DiscoveryRun-rad', async () => {
    const completedRun = await prisma.discoveryRun.create({
      data: {
        brfId: testBrfIdA,
        status: 'COMPLETED',
        completedAt: new Date(),
        candidatesFound: 3,
      },
    });

    const service = buildService();
    await service.onModuleInit();

    const after = await prisma.discoveryRun.findUniqueOrThrow({
      where: { id: completedRun.id },
    });
    expect(after.status).toBe('COMPLETED');
    expect(after.errorMessage).toBeNull();
    expect(after.candidatesFound).toBe(3);
  });

  it('N: statusuppslag (getBatchImportRun) fungerar oberoende av vilken service-instans som frågar - DB-lagrad, inte lokalt state', async () => {
    const { candidate, url } = await createPendingCandidate(
      testBrfIdA,
      'n-refresh',
    );
    const pdf = await createUniquePdfBuffer('n-refresh');
    const startingService = buildService(new Map([[url, { body: pdf }]]));

    const { runId } = await startingService.startBatchImport([candidate.id]);
    createdRunIds.push(runId);
    await waitForBatchTerminalStatus(startingService, runId);

    // En helt FRÄSCH service-instans (simulerar en ny HTTP-request/sidladdning).
    const freshService = buildService();
    const run = await freshService.getBatchImportRun(runId);
    expect(run.status).toBe('COMPLETED');
    expect(run.candidates[0].status).toBe('IMPORTED');
  });

  it('O: concurrency - en andra batch-import kan inte startas medan en redan är PENDING/RUNNING', async () => {
    const c1 = await createPendingCandidate(testBrfIdA, 'o-concurrency-1');
    const c2 = await createPendingCandidate(testBrfIdA, 'o-concurrency-2');
    // Inget SafeHttpClient-svar konfigurerat -> första körningen fastnar INTE
    // (den blir COMPLETED med ett FAILED item), men vi hinner starta en andra
    // INNAN den första hunnit sätta status=RUNNING->COMPLETED genom att inte
    // avvakta - startBatchImport() returnerar redan innan bakgrundsarbetet är
    // klart, så andra anropet ska träffa PENDING/RUNNING-spärren.
    const service = buildService();

    const { runId: firstRunId } = await service.startBatchImport([
      c1.candidate.id,
    ]);
    createdRunIds.push(firstRunId);

    await expect(service.startBatchImport([c2.candidate.id])).rejects.toThrow(
      /pågår redan/,
    );

    await waitForBatchTerminalStatus(service, firstRunId);
  });

  it('P: en redan IMPORTED kandidat i en batch räknas som lyckad (idempotent), ingen dubblett skapas', async () => {
    const { candidate, url } = await createPendingCandidate(
      testBrfIdA,
      'p-idempotent',
    );
    const pdf = await createUniquePdfBuffer('p-idempotent');
    const service = buildService(new Map([[url, { body: pdf }]]));

    const { runId: firstRunId } = await service.startBatchImport([
      candidate.id,
    ]);
    createdRunIds.push(firstRunId);
    const firstRun = await waitForBatchTerminalStatus(service, firstRunId);
    const importedDocumentId = firstRun.candidates[0].importedDocumentId;
    expect(importedDocumentId).toBeTruthy();

    // Andra batchen (efter att den första är helt klar) inkluderar SAMMA,
    // redan importerade kandidat.
    const { runId: secondRunId } = await service.startBatchImport([
      candidate.id,
    ]);
    createdRunIds.push(secondRunId);
    const secondRun = await waitForBatchTerminalStatus(service, secondRunId);

    expect(secondRun.failedItems).toBe(0); // idempotent, INTE ett fel
    expect(secondRun.candidates[0].status).toBe('IMPORTED');
    expect(secondRun.candidates[0].importedDocumentId).toBe(importedDocumentId); // SAMMA dokument, ingen dubblett

    const documentCount = await prisma.document.count({
      where: { brfId: testBrfIdA, title: { contains: 'p-idempotent' } },
    });
    expect(documentCount).toBe(1);
  });

  it('Q: en REDAN AVVISAD (REJECTED) kandidat i en batch räknas som misslyckad, kraschar inte hela batchen', async () => {
    const { candidate, url } = await createPendingCandidate(
      testBrfIdA,
      'q-rejected',
    );
    await prisma.documentCandidate.update({
      where: { id: candidate.id },
      data: { status: 'REJECTED' },
    });
    const other = await createPendingCandidate(testBrfIdA, 'q-other-ok');
    const pdf = await createUniquePdfBuffer('q-other-ok');
    const service = buildService(new Map([[other.url, { body: pdf }]]));

    const { runId } = await service.startBatchImport([
      candidate.id,
      other.candidate.id,
    ]);
    createdRunIds.push(runId);
    const run = await waitForBatchTerminalStatus(service, runId);

    expect(run.status).toBe('COMPLETED');
    expect(run.failedItems).toBe(1);
    expect(run.candidates.find((c) => c.id === candidate.id)!.status).toBe(
      'REJECTED',
    ); // rörs inte
    expect(
      run.candidates.find((c) => c.id === other.candidate.id)!.status,
    ).toBe('IMPORTED');
    void url;
  });

  it('R: proveniens är identisk med individuell godkänn-och-importera - samma Source/sourceReference-mönster, ingen ny parallell väg', async () => {
    const { candidate, url } = await createPendingCandidate(
      testBrfIdA,
      'r-provenance',
    );
    const pdf = await createUniquePdfBuffer('r-provenance');
    const service = buildService(new Map([[url, { body: pdf }]]));

    const { runId } = await service.startBatchImport([candidate.id]);
    createdRunIds.push(runId);
    const run = await waitForBatchTerminalStatus(service, runId);

    const document = await prisma.document.findUniqueOrThrow({
      where: { id: run.candidates[0].importedDocumentId! },
      include: { source: true },
    });
    expect(document.source?.type).toBe('WEBSITE');
    expect(document.source?.url).toBe(url);
    expect(document.status).toBe('TEXT_EXTRACTED'); // textextraktionen kördes verkligen, samma pipeline

    const reviewedCandidate = await prisma.documentCandidate.findUniqueOrThrow({
      where: { id: candidate.id },
    });
    expect(reviewedCandidate.reviewedAt).not.toBeNull(); // samma fält som individuell godkänn sätter, inget nytt
  });

  it('S: en batch över FLERA BRF:er i samma körning fungerar korrekt (run är inte BRF-scopad)', async () => {
    const a = await createPendingCandidate(testBrfIdA, 's-multi-a');
    const b = await createPendingCandidate(testBrfIdB, 's-multi-b');
    const pdfA = await createUniquePdfBuffer('s-multi-a');
    const pdfB = await createUniquePdfBuffer('s-multi-b');
    const service = buildService(
      new Map([
        [a.url, { body: pdfA }],
        [b.url, { body: pdfB }],
      ]),
    );

    const { runId } = await service.startBatchImport([
      a.candidate.id,
      b.candidate.id,
    ]);
    createdRunIds.push(runId);
    const run = await waitForBatchTerminalStatus(service, runId);

    expect(run.failedItems).toBe(0);
    const docA = await prisma.document.findUniqueOrThrow({
      where: {
        id: run.candidates.find((c) => c.id === a.candidate.id)!
          .importedDocumentId!,
      },
    });
    const docB = await prisma.document.findUniqueOrThrow({
      where: {
        id: run.candidates.find((c) => c.id === b.candidate.id)!
          .importedDocumentId!,
      },
    });
    expect(docA.brfId).toBe(testBrfIdA);
    expect(docB.brfId).toBe(testBrfIdB);
  });

  it('T: en hängande/aldrig-svarande kandidat kan inte frysa hela batchen för evigt (per-item-tidsgräns, DEL 18/21)', async () => {
    // Hittad LIVE under DEL 18 (en riktig extern URL hängde >4 min utan att
    // SafeHttpClients egen tidsgräns löste ut) - detta test bevisar
    // MEKANISMEN (withItemTimeout) direkt, med ett kort testvärde istället
    // för att vänta 120 riktiga sekunder. Produktionsvärdet återställs alltid
    // efteråt, även om testet failar.
    DocumentDiscoveryService.__setBatchItemTimeoutMsForTests(150);
    try {
      const stuck = await createPendingCandidate(testBrfIdA, 't-timeout');
      const other = await createPendingCandidate(
        testBrfIdA,
        't-timeout-other-ok',
      );
      const pdf = await createUniquePdfBuffer('t-timeout-other-ok');
      const neverResolves = new Map<
        string,
        { body: Buffer; contentType?: string }
      >();
      neverResolves.set(other.url, { body: pdf });
      const safeHttp = {
        fetch: (url: string) => {
          if (url === stuck.url) return new Promise(() => {}); // löser sig ALDRIG - simulerar den riktiga hängningen
          const response = neverResolves.get(url);
          if (!response) throw new Error(`inget svar konfigurerat för ${url}`);
          return Promise.resolve({
            finalUrl: url,
            statusCode: 200,
            headers: {
              'content-type': response.contentType ?? 'application/pdf',
            },
            body: response.body,
          });
        },
      } as unknown as SafeHttpClient;
      const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
      const service = new DocumentDiscoveryService(
        prisma,
        documentsService,
        safeHttp,
        pdfIdentityInspector,
        [],
      );

      const { runId } = await service.startBatchImport([
        stuck.candidate.id,
        other.candidate.id,
      ]);
      createdRunIds.push(runId);
      const run = await waitForBatchTerminalStatus(service, runId, 10000);

      expect(run.status).toBe('COMPLETED'); // batchen fastnar INTE
      expect(run.totalItems).toBe(2);
      expect(run.processedItems).toBe(2); // BÅDA hanterade, ingen fastnade
      expect(run.failedItems).toBe(1); // den hängande räknas som misslyckad...
      expect(
        run.candidates.find((c) => c.id === other.candidate.id)!.status,
      ).toBe('IMPORTED'); // ...men den ANDRA gick ändå igenom
    } finally {
      DocumentDiscoveryService.__setBatchItemTimeoutMsForTests(120_000);
    }
  });
});
