import 'dotenv/config';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LocalFilesystemStorageProvider } from '../storage/local-filesystem-storage.provider';
import { TextExtractionService } from '../documents/text-extraction.service';
import { DocumentsService } from '../documents/documents.service';
import { DocumentDiscoveryService } from '../document-discovery/document-discovery.service';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import {
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from '../document-discovery/providers/discovery-provider.interface';
import { OcrService } from '../ocr/ocr.service';
import { buildScannedPdf } from '../ocr/__fixtures__/build-scanned-pdf';
import { BoardExtractionService } from '../board-extraction/board-extraction.service';
import { BoardObservationService } from '../board-extraction/board-observation.service';
import { ExternalSourcesService } from '../external-sources/external-sources.service';
import { BoardContactService } from '../external-sources/board-contact.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { WorkQueueService } from './work-queue.service';
import {
  WorkQueueExecutorService,
  EXECUTABLE_ACTION_TYPES,
} from './work-queue-executor.service';
import {
  BrfWorkItem,
  DiscoveryMethod,
  DocumentType,
} from '../../generated/prisma/client';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-022B DEL 28: integrationstester mot dev-databasen + en riktig, isolerad
 * temp-storage (aldrig `backend/storage/`, se `afterAll`). Fakes ENDAST för
 * nätverksberoende delar (discovery-providern) - OCR/board-extraction körs
 * RIKTIGT (samma princip som ocr.service.integration.spec.ts) eftersom det
 * är exakt de befintliga, oförändrade tjänsterna som ska verifieras
 * tillsammans med den nya orkestreringen.
 */

class FakeDiscoveryProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  public callCount = 0;

  constructor(
    private readonly results: DiscoveryCandidateInput[],
    private readonly delayMs = 0,
  ) {}

  async discover(): Promise<DiscoveryCandidateInput[]> {
    this.callCount += 1;
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    return this.results;
  }
}

interface FakeWebResponse {
  body: Buffer;
  contentType?: string;
  statusCode?: number;
}

/**
 * BRF-022C: konfigurerbar per URL (samma mönster som
 * document-discovery.integration.spec.ts) - en okonfigurerad URL kastar,
 * vilket t.ex. gör att `fetchRobotsRules()` (som fångar fel och tolkar det
 * som "inga regler") faller tillbaka till "tillåtet" utan att robots.txt
 * behöver konfigureras explicit i varje test.
 */
class FakeSafeHttpClient {
  constructor(
    private readonly responsesByUrl: Map<string, FakeWebResponse> = new Map(),
  ) {}

  fetch(url: string) {
    const response = this.responsesByUrl.get(url);
    if (!response) {
      throw new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${url}`);
    }
    return Promise.resolve({
      finalUrl: url,
      statusCode: response.statusCode ?? 200,
      headers: { 'content-type': response.contentType ?? 'text/html' },
      body: response.body,
    });
  }
}

function generateValidOrgNumber(seed: number): string {
  const base = String(Math.abs(Math.floor(seed)) % 1000000000).padStart(9, '0');
  let total = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  const checkDigit = (10 - (total % 10)) % 10;
  const digits = `${base}${checkDigit}`;
  return `${digits.slice(0, 6)}-${digits.slice(6)}`;
}

describe('WorkQueueExecutorService (BRF-022B, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let storage: LocalFilesystemStorageProvider;
  let tempStorageDir: string;
  let completenessService: BrfCompletenessService;
  let workQueueService: WorkQueueService;
  let ocrService: OcrService;
  let boardExtraction: BoardExtractionService;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tempStorageDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'brf-022b-executor-'),
    );
    storage = new LocalFilesystemStorageProvider(tempStorageDir);
    completenessService = new BrfCompletenessService(prisma);
    workQueueService = new WorkQueueService(prisma, completenessService);
    ocrService = new OcrService(prisma, storage);
    boardExtraction = new BoardExtractionService(prisma);
  }, 30000);

  afterAll(async () => {
    if (createdBrfIds.length > 0) {
      // BRF-113 (§25): Source har ingen BRF-FK och överlever cascaden - samla
      // fixturernas egna Source-id:n FÖRE raderingen och ta bort exakt dem EFTER.
      const ownedSourceIds = await collectSourceIdsOwnedByBrfs(
        prisma,
        createdBrfIds,
      );
      await prisma.brf.deleteMany({ where: { id: { in: createdBrfIds } } });
      await deleteSourcesByIds(prisma, ownedSourceIds);
    }
    await fs.rm(tempStorageDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }, 30000);

  function buildExecutor(
    providerResults: DiscoveryCandidateInput[],
    delayMs = 0,
    webResponses: Map<string, FakeWebResponse> = new Map(),
  ) {
    const provider = new FakeDiscoveryProvider(providerResults, delayMs);
    const safeHttp = new FakeSafeHttpClient(
      webResponses,
    ) as unknown as SafeHttpClient;
    const pdfIdentityInspector = new PdfIdentityInspector(safeHttp);
    const textExtraction = new TextExtractionService(prisma, storage);
    const documentsService = new DocumentsService(
      prisma,
      storage,
      textExtraction,
    );
    const documentDiscovery = new DocumentDiscoveryService(
      prisma,
      documentsService,
      safeHttp,
      pdfIdentityInspector,
      [provider],
    );
    const externalSources = new ExternalSourcesService(prisma, safeHttp);
    const boardContact = new BoardContactService(prisma, safeHttp);
    const executor = new WorkQueueExecutorService(
      prisma,
      completenessService,
      documentDiscovery,
      ocrService,
      boardExtraction,
      new BoardObservationService(prisma),
      externalSources,
      boardContact,
    );
    return { executor, provider, externalSources, boardContact };
  }

  async function createTestBrf(
    name: string,
    overrides: Partial<{ hasBolagsverket: boolean; website: string }> = {},
  ) {
    const brf = await prisma.brf.create({
      data: {
        name,
        organisationNumber: generateValidOrgNumber(
          Date.now() + Math.random() * 1_000_000,
        ),
        website: overrides.website,
      },
    });
    createdBrfIds.push(brf.id);
    if (overrides.hasBolagsverket) {
      await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: brf.id,
          organisationNumber: brf.organisationNumber!,
          fetchedAt: new Date(),
        },
      });
    }
    return brf;
  }

  /** Skapar ett RIKTIGT Document (sparat via den riktiga StorageProvidern) - krävs för RUN_OCR (läser filen). */
  async function createRealAnnualReportDocument(input: {
    brfId: string;
    pdfBuffer: Buffer;
    status: 'OCR_REQUIRED' | 'TEXT_EXTRACTED';
    fiscalYear?: number;
    seedText?: { pageNumber: number; rawText: string }[];
  }) {
    const documentId = `test-exec-${Math.random().toString(36).slice(2)}`;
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
        title: 'Testårsredovisning',
        fiscalYear: input.fiscalYear ?? null,
        originalFileName: 'test.pdf',
        storagePath,
        fileHash: `hash-${documentId}`,
        fileSizeBytes: input.pdfBuffer.length,
        mimeType: 'application/pdf',
        status: input.status,
      },
    });
    if (input.seedText) {
      await prisma.documentText.createMany({
        data: input.seedText.map((t) => ({
          documentId: document.id,
          pageNumber: t.pageNumber,
          rawText: t.rawText,
          extractionMethod: 'PDF_TEXT_LAYER',
        })),
      });
    }
    return document;
  }

  async function addUnverifiedBoardMember(brfId: string, documentId: string) {
    const source = await prisma.source.create({
      data: { type: 'DOCUMENT', capturedAt: new Date(), reliability: 'HIGH' },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id },
    });
    return prisma.boardMember.create({
      data: {
        brfId,
        name: 'Test Testsson',
        role: 'LEDAMOT',
        documentId,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  async function addUnverifiedContact(brfId: string) {
    const source = await prisma.source.create({
      data: { type: 'WEBSITE', capturedAt: new Date(), reliability: 'MEDIUM' },
    });
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id },
    });
    return prisma.brfContact.create({
      data: {
        brfId,
        category: 'BRF_GENERAL',
        email: 'test@example-test.invalid',
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  async function waitForSettled(
    id: string,
    timeoutMs = 90000,
  ): Promise<BrfWorkItem> {
    const start = Date.now();
    for (;;) {
      const item = await prisma.brfWorkItem.findUniqueOrThrow({
        where: { id },
      });
      if (
        item.status === 'COMPLETED' ||
        item.status === 'FAILED' ||
        item.status === 'CANCELLED'
      ) {
        return item;
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `Arbetspost ${id} blev aldrig klar inom ${timeoutMs}ms (status=${item.status}).`,
        );
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // -----------------------------------------------------------------
  // DEL 3: atomisk claim
  // -----------------------------------------------------------------

  it('DEL 3: atomisk claim - av två SAMTIDIGA updateMany-anrop lyckas exakt ett', async () => {
    const brf = await createTestBrf('Atomisk claim');
    const item = await prisma.brfWorkItem.create({
      data: { brfId: brf.id, actionType: 'FIND_ANNUAL_REPORT', reason: 'test' },
    });
    const [r1, r2] = await Promise.all([
      prisma.brfWorkItem.updateMany({
        where: { id: item.id, status: 'PENDING' },
        data: { status: 'RUNNING', startedAt: new Date() },
      }),
      prisma.brfWorkItem.updateMany({
        where: { id: item.id, status: 'PENDING' },
        data: { status: 'RUNNING', startedAt: new Date() },
      }),
    ]);
    expect([r1.count, r2.count].sort()).toEqual([0, 1]);
  });

  // -----------------------------------------------------------------
  // Dubbelstart
  // -----------------------------------------------------------------

  it('dubbelstart: två start()-anrop nästan samtidigt ger bara EN faktisk exekvering', async () => {
    const brf = await createTestBrf('Dubbelstart');
    const { executor, provider } = buildExecutor([], 50);
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });

    await Promise.all([executor.start(item.id), executor.start(item.id)]);
    await waitForSettled(item.id, 15000);

    expect(provider.callCount).toBe(1);
  });

  it('dubbelstart efter avslutad körning: ett nytt start()-anrop ger ConflictException', async () => {
    const brf = await createTestBrf('Dubbelstart efter klar');
    const { executor } = buildExecutor([]);
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });

    await executor.start(item.id);
    await waitForSettled(item.id, 15000);

    await expect(executor.start(item.id)).rejects.toThrow(
      'Endast väntande arbetsposter kan startas.',
    );
  });

  // -----------------------------------------------------------------
  // Revalidering / stale
  // -----------------------------------------------------------------

  it('stale/no-longer-applicable: RUN_OCR på ett dokument som redan blivit TEXT_EXTRACTED innan start ger COMPLETED/NO_LONGER_APPLICABLE - ingen OCR körs', async () => {
    const brf = await createTestBrf('Stale RUN_OCR');
    const pdf = await buildScannedPdf([['Sida']]);
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: pdf,
      status: 'OCR_REQUIRED',
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'RUN_OCR',
    });

    // Någon annan löste behovet manuellt medan posten låg PENDING.
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: 'TEXT_EXTRACTED' },
    });

    const { executor } = buildExecutor([]);
    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('NO_LONGER_APPLICABLE');
    const texts = await prisma.documentText.count({
      where: { documentId: doc.id },
    });
    expect(texts).toBe(0); // ingen OCR-text skrevs
  }, 20000);

  it('EXTRACT_BOARD validation: ingen textextraherad årsredovisning kvar vid starttillfället ger COMPLETED/NO_LONGER_APPLICABLE', async () => {
    const brf = await createTestBrf('Stale EXTRACT_BOARD');
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: await buildScannedPdf([['Sida']]),
      status: 'TEXT_EXTRACTED',
      seedText: [{ pageNumber: 1, rawText: 'Text utan styrelseinnehåll.' }],
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'EXTRACT_BOARD',
    });

    // Dokumentet togs bort/blev otillgängligt igen innan posten hann köras (t.ex. re-OCR pågår).
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: 'OCR_RUNNING' },
    });

    const { executor } = buildExecutor([]);
    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('NO_LONGER_APPLICABLE');
    const members = await prisma.boardMember.count({
      where: { documentId: doc.id },
    });
    expect(members).toBe(0);
  }, 20000);

  // -----------------------------------------------------------------
  // FIND_ANNUAL_REPORT
  // -----------------------------------------------------------------

  it('FIND_ANNUAL_REPORT: hittar kandidater via document-discovery-servicen, skapar ENDAST DocumentCandidate (ingen import/OCR/extraktion)', async () => {
    const brf = await createTestBrf('FIND_ANNUAL_REPORT', {
      website: 'http://example-test.invalid',
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });
    const { executor } = buildExecutor([
      {
        url: 'http://example-test.invalid/arsredovisning-2025.pdf',
        sourceDomain: 'example-test.invalid',
        discoveredFileName: 'arsredovisning-2025.pdf',
        suggestedDocumentType: DocumentType.ANNUAL_REPORT,
        suggestedFiscalYear: 2025,
        title: 'Årsredovisning 2025',
        discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
        relevanceScore: 80,
        notes: 'testfynd',
      },
    ]);

    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    expect(settled.resultSummary).toContain('1 årsredovisningskandidat');

    const candidates = await prisma.documentCandidate.findMany({
      where: { brfId: brf.id },
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].status).toBe('PENDING'); // väntar på mänsklig granskning - INTE auto-importerad
    const documents = await prisma.document.count({ where: { brfId: brf.id } });
    expect(documents).toBe(0); // inget Document skapat - bara en kandidat
  }, 20000);

  it('FIND_ANNUAL_REPORT: 0 fynd är ett giltigt, framgångsrikt resultat (COMPLETED/SUCCESS)', async () => {
    const brf = await createTestBrf('FIND_ANNUAL_REPORT 0 fynd', {
      website: 'http://example-tom.invalid',
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });
    const { executor } = buildExecutor([]);

    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    expect(settled.resultSummary).toContain('Inga årsredovisningskandidater');
  }, 20000);

  // -----------------------------------------------------------------
  // RUN_OCR (riktig körning)
  // -----------------------------------------------------------------

  it('RUN_OCR: kör riktig OCR (BRF-021B2 oförändrad), skapar DocumentText, sätter TEXT_EXTRACTED, rapporterar genuin progress i resultData', async () => {
    const brf = await createTestBrf('RUN_OCR verklig körning');
    const pdf = await buildScannedPdf([
      ['Styrelsen har under året bestått av', 'Anna Andersson, Ordförande'],
      ['Sida två.'],
    ]);
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: pdf,
      status: 'OCR_REQUIRED',
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'RUN_OCR',
    });
    const { executor } = buildExecutor([]);

    await executor.start(item.id);

    // DEL 14: pollar UNDER körningen och förväntar sig att se genuin
    // sid-för-sid-progress (pagesProcessed < totalPages) minst en gång
    // innan jobbet är klart - inte bara det slutgiltiga resultatet.
    let sawPartialProgress = false;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      const current = await prisma.brfWorkItem.findUniqueOrThrow({
        where: { id: item.id },
      });
      if (current.status === 'COMPLETED' || current.status === 'FAILED') break;
      const data = current.resultData as {
        pagesProcessed?: number;
        totalPages?: number;
      } | null;
      if (data?.totalPages && (data.pagesProcessed ?? 0) < data.totalPages) {
        sawPartialProgress = true;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    const settled = await waitForSettled(item.id, 60000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    expect(settled.resultSummary).toMatch(/sidor OCR-behandlade/);
    // Progress är "best effort" - kör snabbt på en kraftfull maskin kan i
    // teorin missa mellansteget helt, men på en 2-sidig PDF med en riktig
    // WASM-OCR-motor är detta i praktiken alltid observerbart.
    expect(sawPartialProgress).toBe(true);

    const fresh = await prisma.document.findUniqueOrThrow({
      where: { id: doc.id },
    });
    expect(fresh.status).toBe('TEXT_EXTRACTED');
    const texts = await prisma.documentText.count({
      where: { documentId: doc.id },
    });
    expect(texts).toBeGreaterThan(0);
  }, 90000);

  // -----------------------------------------------------------------
  // EXTRACT_BOARD (riktig körning)
  // -----------------------------------------------------------------

  it('EXTRACT_BOARD (BRF-114 hardening): kör observationsextraktionen - skapar ExtractedFinding för granskning, ALDRIG BoardMember', async () => {
    const brf = await createTestBrf('EXTRACT_BOARD verklig körning');
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: await buildScannedPdf([['Sida']]),
      status: 'TEXT_EXTRACTED',
      fiscalYear: 2025,
      seedText: [
        {
          pageNumber: 1,
          rawText:
            'Förvaltningsberättelse\nStyrelsen har under året bestått av\nAnna Andersson, Ordförande\nPeter Karlsson, Ledamot',
        },
      ],
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'EXTRACT_BOARD',
    });
    const { executor } = buildExecutor([]);

    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 20000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    expect(settled.resultSummary).toMatch(/styrelseobservation/);
    expect(settled.resultSummary).toMatch(/granskning krävs/);

    const members = await prisma.boardMember.count({
      where: { documentId: doc.id },
    });
    expect(members).toBe(0);
    const findings = await prisma.extractedFinding.findMany({
      where: { brfId: brf.id, findingType: 'BOARD_MEMBER_MENTION' },
    });
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(f.verificationStatus).toBe('UNVERIFIED');
  }, 20000);

  // -----------------------------------------------------------------
  // Icke-exekverbara actions (DEL 9/10)
  // -----------------------------------------------------------------

  it('REVIEW_BOARD blockeras med "kräver manuell granskning" - ingen exekvering, posten förblir PENDING', async () => {
    const brf = await createTestBrf('REVIEW_BOARD blockerad');
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: await buildScannedPdf([['Sida']]),
      status: 'TEXT_EXTRACTED',
    });
    await addUnverifiedBoardMember(brf.id, doc.id);
    const item = await workQueueService.create(brf.id, {
      actionType: 'REVIEW_BOARD',
    });
    const { executor } = buildExecutor([]);

    await expect(executor.start(item.id)).rejects.toThrow(
      'Åtgärden kräver manuell granskning.',
    );

    const fresh = await prisma.brfWorkItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(fresh.status).toBe('PENDING');
  }, 20000);

  it('REVIEW_CONTACTS blockeras med "kräver manuell granskning"', async () => {
    const brf = await createTestBrf('REVIEW_CONTACTS blockerad');
    await addUnverifiedContact(brf.id);
    const item = await workQueueService.create(brf.id, {
      actionType: 'REVIEW_CONTACTS',
    });
    const { executor } = buildExecutor([]);

    await expect(executor.start(item.id)).rejects.toThrow(
      'Åtgärden kräver manuell granskning.',
    );
  });

  it('en icke-exekverbar men icke-granskningsaction (COMPLETE_BROADBAND) blockeras med ett eget, tydligt meddelande', async () => {
    const brf = await createTestBrf('COMPLETE_BROADBAND ej stödd');
    const item = await workQueueService.create(brf.id, {
      actionType: 'COMPLETE_BROADBAND',
    });
    const { executor } = buildExecutor([]);

    await expect(executor.start(item.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
    await expect(executor.start(item.id)).rejects.toThrow(
      /kan inte köras automatiskt/,
    );
    expect(EXECUTABLE_ACTION_TYPES).not.toContain('COMPLETE_BROADBAND');
  });

  // -----------------------------------------------------------------
  // Felisolering
  // -----------------------------------------------------------------

  it('failure isolation: ett jobb som misslyckas (trasig PDF) påverkar INTE ett annat, oberoende jobb', async () => {
    const brfFail = await createTestBrf('Fel-isolering (misslyckas)');
    const brokenDoc = await createRealAnnualReportDocument({
      brfId: brfFail.id,
      pdfBuffer: Buffer.from('detta är inte en giltig PDF'),
      status: 'OCR_REQUIRED',
    });
    const failItem = await workQueueService.create(brfFail.id, {
      actionType: 'RUN_OCR',
    });

    const brfOk = await createTestBrf('Fel-isolering (lyckas)', {
      website: 'http://ok-test.invalid',
    });
    const okItem = await workQueueService.create(brfOk.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });

    const { executor } = buildExecutor([]);
    await executor.start(failItem.id);
    await executor.start(okItem.id);

    const [failSettled, okSettled] = await Promise.all([
      waitForSettled(failItem.id, 20000),
      waitForSettled(okItem.id, 20000),
    ]);

    expect(failSettled.status).toBe('FAILED');
    expect(failSettled.errorMessage).toBeTruthy();
    expect(okSettled.status).toBe('COMPLETED');
    expect(okSettled.resultOutcome).toBe('SUCCESS');

    const brokenDocFresh = await prisma.document.findUniqueOrThrow({
      where: { id: brokenDoc.id },
    });
    expect(brokenDocFresh.status).toBe('EXTRACTION_FAILED'); // domänstatusen är fortfarande korrekt hanterad
  }, 30000);

  // -----------------------------------------------------------------
  // Retry (DEL 17)
  // -----------------------------------------------------------------

  it('retry: skapar en NY post från en FAILED post (samma actionType, fortfarande tillämplig) - den gamla postens historik/errorMessage bevaras oförändrad', async () => {
    const brf = await createTestBrf('Retry');
    // Dokumentet är FORTFARANDE genuint OCR_REQUIRED - simulerar ett jobb
    // som misslyckades av en orelaterad, transient anledning (inte en PDF
    // som blev EXTRACTION_FAILED, vilket per design ändrar rekommendationen
    // till MANUAL_REVIEW - se "RUN_OCR validation"-testen ovan).
    await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: await buildScannedPdf([['Sida']]),
      status: 'OCR_REQUIRED',
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'RUN_OCR',
    });
    await prisma.brfWorkItem.update({
      where: { id: item.id },
      data: {
        status: 'FAILED',
        finishedAt: new Date(),
        errorMessage: 'Simulerat transient infrastrukturfel (test).',
      },
    });

    const retried = await workQueueService.retry(item.id);
    expect(retried.id).not.toBe(item.id);
    expect(retried.status).toBe('PENDING');
    expect(retried.brfId).toBe(brf.id);
    expect(retried.actionType).toBe('RUN_OCR');

    const oldStillFailed = await prisma.brfWorkItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(oldStillFailed.status).toBe('FAILED');
    expect(oldStillFailed.errorMessage).toBe(
      'Simulerat transient infrastrukturfel (test).',
    );
  }, 20000);

  it('retry på en icke-FAILED post kastar ConflictException', async () => {
    const brf = await createTestBrf('Retry på PENDING');
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });
    await expect(workQueueService.retry(item.id)).rejects.toThrow(
      'Endast misslyckade arbetsposter kan startas om.',
    );
  });

  // -----------------------------------------------------------------
  // Orphan recovery (DEL 18) + ingen automatisk exekvering vid uppstart
  // -----------------------------------------------------------------

  it('orphan recovery: en RUNNING-post vid onModuleInit() markeras FAILED med en tydlig systemorsak', async () => {
    const brf = await createTestBrf('Orphan recovery');
    const item = await prisma.brfWorkItem.create({
      data: {
        brfId: brf.id,
        actionType: 'FIND_ANNUAL_REPORT',
        reason: 'test',
        status: 'RUNNING',
        startedAt: new Date(),
      },
    });

    const { executor } = buildExecutor([]);
    await executor.onModuleInit();

    const fresh = await prisma.brfWorkItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(fresh.status).toBe('FAILED');
    expect(fresh.errorMessage).toBe(
      'Backend startades om medan jobbet kördes.',
    );
    expect(fresh.finishedAt).not.toBeNull();
  });

  it('ingen automatisk exekvering vid uppstart: en PENDING-post rörs INTE av onModuleInit()', async () => {
    const brf = await createTestBrf('Ingen auto-exekvering vid uppstart');
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });
    const { executor, provider } = buildExecutor([]);

    await executor.onModuleInit();

    const fresh = await prisma.brfWorkItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(fresh.status).toBe('PENDING');
    expect(provider.callCount).toBe(0);
  });

  // -----------------------------------------------------------------
  // Max concurrency 1 (DEL 12)
  // -----------------------------------------------------------------

  it('DEL 12: "starta valda" kör sekventiellt - aldrig två poster RUNNING samtidigt', async () => {
    const brfA = await createTestBrf('Concurrency A', {
      website: 'http://a-test.invalid',
    });
    const brfB = await createTestBrf('Concurrency B', {
      website: 'http://b-test.invalid',
    });
    const itemA = await workQueueService.create(brfA.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });
    const itemB = await workQueueService.create(brfB.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });

    const { executor } = buildExecutor([], 300); // artificiell fördröjning så överlapp hade synts om den fanns

    const startBatchPromise = executor.startBatch([itemA.id, itemB.id]);

    let sawSimultaneousRunning = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const [a, b] = await Promise.all([
        prisma.brfWorkItem.findUniqueOrThrow({ where: { id: itemA.id } }),
        prisma.brfWorkItem.findUniqueOrThrow({ where: { id: itemB.id } }),
      ]);
      if (a.status === 'RUNNING' && b.status === 'RUNNING')
        sawSimultaneousRunning = true;
      if (
        a.status !== 'PENDING' &&
        a.status !== 'RUNNING' &&
        b.status !== 'PENDING' &&
        b.status !== 'RUNNING'
      )
        break;
      await new Promise((r) => setTimeout(r, 30));
    }

    await startBatchPromise;
    await waitForSettled(itemA.id, 15000);
    await waitForSettled(itemB.id, 15000);

    expect(sawSimultaneousRunning).toBe(false);
  }, 20000);

  // -----------------------------------------------------------------
  // BRF-022C DEL 17: FIND_WEBSITE
  // -----------------------------------------------------------------

  async function createVerifiedCandidate(
    brfId: string,
    url: string,
    kind: 'BRF_WEBSITE' | 'MANAGER_PAGE',
    status: 'APPROVED' | 'CRAWLED' = 'CRAWLED',
  ) {
    return prisma.externalSourceCandidate.create({
      data: {
        brfId,
        url,
        domain: new URL(url).hostname,
        kind,
        discoveryMethod: 'MANUAL',
        status,
        identityConfidence: 'HIGH',
      },
    });
  }

  it('FIND_WEBSITE: verklig identitetskontroll av en känd webbadress som redan ÄR Brf.website skapar en SAME_AS_CURRENT-kandidat (BRF-072A DEL 15) - godkänner ALDRIG automatiskt en ANNAN webbadress', async () => {
    const url = 'http://website-test-022c.invalid/';
    const brf = await createTestBrf('FIND_WEBSITE verklig körning', {
      website: url,
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_WEBSITE',
    });
    const webResponses = new Map<string, FakeWebResponse>([
      [
        url,
        {
          body: Buffer.from(
            `<html><body><p>${brf.name}</p><p>Org.nr ${brf.organisationNumber}</p></body></html>`,
            'utf-8',
          ),
        },
      ],
    ]);
    const { executor } = buildExecutor([], 0, webResponses);

    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    expect(settled.resultSummary).toContain('1 webbplatskandidat(er)');

    const candidates = await prisma.externalSourceCandidate.findMany({
      where: { brfId: brf.id, kind: 'BRF_WEBSITE' },
    });
    expect(candidates).toHaveLength(1);
    // BRF-072A DEL 15: kandidatens URL är här redan EXAKT densamma som
    // Brf.website (testets egen `url`-konstant, se ovan) - inget mänskligt
    // beslut återstår, så den skapas direkt som SAME_AS_CURRENT istället för
    // att i onödan landa i "väntar på granskning" (den ursprungliga DEL 2-
    // avsikten - "godkänner aldrig automatiskt" - gäller fortfarande för en
    // ANNAN, ännu ej bekräftad webbadress; se website-review.service-testerna
    // för det fallet).
    expect(candidates[0].status).toBe('SAME_AS_CURRENT');
    expect(candidates[0].appliedAt).toBeNull(); // aldrig fabricerad - inget appliedAt/appliedById satt
  }, 20000);

  it('FIND_WEBSITE: 0 fynd (BRF saknar känd webbadress att kontrollera) är ett giltigt, framgångsrikt resultat', async () => {
    const brf = await createTestBrf('FIND_WEBSITE utan webbadress');
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_WEBSITE',
    });
    const { executor } = buildExecutor([]);

    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    expect(settled.resultSummary).toContain(
      'Ingen webbplats kunde kontrolleras',
    );

    const candidates = await prisma.externalSourceCandidate.count({
      where: { brfId: brf.id },
    });
    expect(candidates).toBe(0);
  }, 20000);

  // -----------------------------------------------------------------
  // BRF-022C DEL 17: FIND_CONTACTS
  // -----------------------------------------------------------------

  it('FIND_CONTACTS blockeras (DEL 9) när ingen godkänd/crawlad källa finns - kan inte ens läggas i kön', async () => {
    const brf = await createTestBrf('FIND_CONTACTS utan källa');
    await expect(
      workQueueService.create(brf.id, { actionType: 'FIND_CONTACTS' }),
    ).rejects.toThrow('Åtgärden är inte tillämplig för denna BRF just nu.');
  });

  it('FIND_CONTACTS: källan avvisas innan start ger COMPLETED/NO_LONGER_APPLICABLE - ingen sökning körs', async () => {
    const brf = await createTestBrf('FIND_CONTACTS källa avvisad innan start', {
      website: 'http://website-avvisad-022c.invalid',
    });
    const candidate = await createVerifiedCandidate(
      brf.id,
      'http://website-avvisad-022c.invalid/kontakt',
      'BRF_WEBSITE',
    );
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_CONTACTS',
    });

    // Källan avvisades manuellt efter att posten köades men innan den hann startas.
    await prisma.externalSourceCandidate.update({
      where: { id: candidate.id },
      data: { status: 'REJECTED' },
    });

    const { executor } = buildExecutor([]);
    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('NO_LONGER_APPLICABLE');
  }, 20000);

  it('FIND_CONTACTS: kör riktig sökning i redan godkända källor, håller kategorierna separerade (BRF_GENERAL/BOARD_ROLE/personkontakt-BoardMember/MANAGING_AGENT)', async () => {
    const websiteUrl = 'http://website-kontakt-022c.invalid/kontakt';
    const managerUrl = 'http://forvaltare-022c.invalid/kontakt';
    const brf = await createTestBrf('FIND_CONTACTS verklig körning', {
      website: 'http://website-kontakt-022c.invalid',
    });
    await createVerifiedCandidate(brf.id, websiteUrl, 'BRF_WEBSITE', 'CRAWLED');
    await createVerifiedCandidate(
      brf.id,
      managerUrl,
      'MANAGER_PAGE',
      'APPROVED',
    );

    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_CONTACTS',
    });
    const webResponses = new Map<string, FakeWebResponse>([
      [
        websiteUrl,
        {
          body: Buffer.from(
            '<html><body><p>Ordförande: Anna Andersson</p><p>info@website-kontakt-022c.invalid</p><p>kassor@website-kontakt-022c.invalid</p></body></html>',
            'utf-8',
          ),
        },
      ],
      [
        managerUrl,
        {
          body: Buffer.from(
            '<html><body><p>forvaltning@forvaltare-022c.invalid</p></body></html>',
            'utf-8',
          ),
        },
      ],
    ]);
    const { executor } = buildExecutor([], 0, webResponses);

    await executor.start(item.id);
    const settled = await waitForSettled(item.id, 15000);

    expect(settled.status).toBe('COMPLETED');
    expect(settled.resultOutcome).toBe('SUCCESS');
    const data = settled.resultData as {
      byCategory: { general: number; role: number; agent: number };
    };
    expect(data.byCategory.general).toBeGreaterThanOrEqual(1);
    expect(data.byCategory.role).toBeGreaterThanOrEqual(1);
    expect(data.byCategory.agent).toBeGreaterThanOrEqual(1);

    const boardMembers = await prisma.boardMember.findMany({
      where: { brfId: brf.id, documentId: null },
    });
    expect(
      boardMembers.some(
        (m) => m.name === 'Anna Andersson' && m.role === 'ORDFORANDE',
      ),
    ).toBe(true);

    const contacts = await prisma.brfContact.findMany({
      where: { brfId: brf.id },
    });
    expect(contacts.find((c) => c.category === 'BRF_GENERAL')?.email).toBe(
      'info@website-kontakt-022c.invalid',
    );
    expect(contacts.find((c) => c.category === 'BOARD_ROLE')?.role).toBe(
      'KASSOR',
    );
    expect(contacts.find((c) => c.category === 'MANAGING_AGENT')?.email).toBe(
      'forvaltning@forvaltare-022c.invalid',
    );
  }, 20000);

  // -----------------------------------------------------------------
  // BRF-022C DEL 4/9/16: whitelist, review-actions fortsatt blockerade
  // -----------------------------------------------------------------

  it('DEL 16: executor-vitlistan innehåller EXAKT fem action-typer efter BRF-022C', () => {
    expect([...EXECUTABLE_ACTION_TYPES].sort()).toEqual(
      [
        'FIND_ANNUAL_REPORT',
        'RUN_OCR',
        'EXTRACT_BOARD',
        'FIND_WEBSITE',
        'FIND_CONTACTS',
      ].sort(),
    );
  });

  it('DEL 4: REVIEW_BOARD är fortfarande aldrig exekverbar efter BRF-022C', async () => {
    const brf = await createTestBrf('REVIEW_BOARD fortfarande blockerad 022C');
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: await buildScannedPdf([['Sida']]),
      status: 'TEXT_EXTRACTED',
    });
    await addUnverifiedBoardMember(brf.id, doc.id);
    const item = await workQueueService.create(brf.id, {
      actionType: 'REVIEW_BOARD',
    });
    const { executor } = buildExecutor([]);

    await expect(executor.start(item.id)).rejects.toThrow(
      'Åtgärden kräver manuell granskning.',
    );
    const fresh = await prisma.brfWorkItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(fresh.status).toBe('PENDING');
  }, 20000);

  // -----------------------------------------------------------------
  // BRF-022C DEL 6/7: RecommendedAction efter jobb, ingen auto-kedjning
  // -----------------------------------------------------------------

  it('DEL 6/7: efter ett avslutat jobb visar listan BRF:ens FÄRSKT omberäknade nästa steg - utan att skapa något nytt work item automatiskt', async () => {
    const brf = await createTestBrf('Next recommended action 022C');
    const item = await workQueueService.create(brf.id, {
      actionType: 'FIND_ANNUAL_REPORT',
    });
    const { executor } = buildExecutor([]);

    await executor.start(item.id);
    await waitForSettled(item.id, 15000);

    const list = await workQueueService.list({
      brfId: brf.id,
      page: 1,
      pageSize: 25,
    });
    const listed = list.items.find((i) => i.id === item.id) as unknown as {
      status: string;
      nextRecommendedAction: { actionType: string } | null;
    };
    expect(listed?.status).toBe('COMPLETED');
    expect(listed?.nextRecommendedAction).not.toBeNull();
    expect(listed?.nextRecommendedAction?.actionType).not.toBe(
      'FIND_ANNUAL_REPORT',
    );

    // DEL 7: INGET nytt work item skapades automatiskt - fortfarande bara den ENA posten.
    const countAfter = await prisma.brfWorkItem.count({
      where: { brfId: brf.id },
    });
    expect(countAfter).toBe(1);
  }, 20000);

  // -----------------------------------------------------------------
  // BRF-022C DEL 10: stale synligt utanför /work-queue
  // -----------------------------------------------------------------

  it('DEL 10: getActiveWorkItemSummaryForBrfIds() flaggar hasStale för en PENDING-post som inte längre är tillämplig - synligt utan att besöka /work-queue', async () => {
    const brf = await createTestBrf('Stale utanfor work-queue 022C');
    const doc = await createRealAnnualReportDocument({
      brfId: brf.id,
      pdfBuffer: await buildScannedPdf([['Sida']]),
      status: 'OCR_REQUIRED',
    });
    const item = await workQueueService.create(brf.id, {
      actionType: 'RUN_OCR',
    });
    // BRF:ens data ändrades (någon annan löste behovet manuellt) medan posten låg PENDING.
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: 'TEXT_EXTRACTED' },
    });
    void item;

    const summary = await completenessService.getActiveWorkItemSummaryForBrfIds(
      [brf.id],
    );
    expect(summary.get(brf.id)).toEqual({ activeCount: 1, hasStale: true });
  }, 20000);

  it('DEL 10: en BRF utan aktiva arbetsposter ger ingen post i sammanfattningen', async () => {
    const brf = await createTestBrf('Ingen aktiv arbetspost 022C');
    const summary = await completenessService.getActiveWorkItemSummaryForBrfIds(
      [brf.id],
    );
    expect(summary.get(brf.id)).toBeUndefined();
  });

  // -----------------------------------------------------------------
  // BRF-022C DEL 13: Kallkällan (verklig produktions-BRF, read-only)
  // -----------------------------------------------------------------

  it('Kallkällan (verklig BRF, read-only): stannar på REVIEW_BOARD efter BRF-022B', async () => {
    const KALLKALLAN_BRF_ID = 'cmskwgken005g70ohe8mcvln5';
    const completeness =
      await completenessService.computeForBrfId(KALLKALLAN_BRF_ID);
    expect(completeness?.recommendedAction.actionType).toBe('REVIEW_BOARD');

    // BRF-022B:s EXTRACT_BOARD-pilot skapade dessa via dokumentextraktion -
    // dokumentbaserade fynd har documentId SATT (STYRELSE-completeness
    // räknar ALLA boardMembers oavsett documentId, till skillnad från
    // KONTAKT-steget som specifikt filtrerar på documentId=null för "aktuell
    // webbstyrelse" - se computeStyrelse()/computeKontakt() i brf-completeness.ts).
    //
    // BRF-044 DEL 9-10: sprintuppdraget körde uttryckligen den riktiga
    // `BoardExtractionService.runForDocument()` mot SAMTLIGA 62 verkliga
    // årsredovisningar i den låsta benchmarkpopulationen (inklusive
    // Kallkällans egna 3 dokument) med det nya, bredare NAME_ROLE-mönstret
    // (se annual-report-board-extractor.ts) - antalet steg därför verkligt
    // och avsiktligt från 9 (BRF-022B:s ursprungliga, smalare pilot) till
    // 22 (verifierat direkt mot dev-databasen 2026-08-26).
    //
    // BRF-045 DEL 4-5: en riktad kvalitetsaudit av samtliga 378 dokument-
    // baserade observationer hittade 2 felaktiga rader specifikt för
    // Kallkällan - "Johannes Wikhede HSB" (2024, organisationsnamnet "HSB"
    // hade läckt in i personnamnet, se board-contact-extractor.ts:s
    // filkommentar) och en sedan tidigare kvarliggande, felaktig dubblett
    // "Fredrik Lundberg" som ORDFORANDE för 2025 (källtexten anger
    // otvetydigt Zeynep Canpinar som ordförande och Fredrik Lundberg som
    // Ledamot för det året - verifierat direkt mot en färsk extraktion av
    // källtexten). Båda borttagna via Prisma ORM (aldrig rå SQL), verifierat
    // idempotent i en efterföljande omkörning. 22 → 20. Detta är INTE en
    // regression - readonly-testet läser genuint aktuell data, och den
    // datan förändrades legitimt av dessa två sprintuppdrags DEL 9-10/4-5.
    //
    // BRF-048 DEL 3-4 (2026-08-27): 20 → 22 igen - denna gång en LEGITIM
    // ÖKNING, inte en återgång till samma bugg. BRF-048:s kontrollerade
    // 80-BRF-discovery hittade Kallkällans AKTUELLA (documentId=null)
    // webbstyrelse för FÖRSTA gången (Martin Surtevall=SEKRETERARE,
    // Yvonne Dahlgren=SUPPLEANT [sedan markerad OUTDATED vid en omkörning])
    // - de 20 HISTORISKA raderna (documentId!==null) är exakt oförändrade,
    // verifierat via en separat count-uppdelning på documentId innan denna
    // ändring gjordes.
    //
    // BRF-050 DEL 4 (2026-08-27): 22 → 23 - ännu en LEGITIM ökning. Den
    // riktade omcrawlen av redan kända, nåbara källor (Population B) hittade
    // Zeynep Canpinar som AKTUELL ORDFORANDE på kallkallan-webbplatsen -
    // samma person är sedan tidigare känd som en HISTORISK Ledamot (2025 års
    // årsredovisning), men detta är första gången hon bekräftas som
    // föreningens NUVARANDE ordförande via en egen, separat aktuell rad
    // (documentId=null) - exakt det beteende BoardContactService.
    // upsertBoardMember() är designad för (ny roll = ny rad, aldrig en
    // skrivning över den historiska raden). De 20 historiska raderna
    // verifierat oförändrade via samma separata count-uppdelning som ovan.
    const boardMemberCount = await prisma.boardMember.count({
      where: { brfId: KALLKALLAN_BRF_ID },
    });
    expect(boardMemberCount).toBe(23);
  });
});
