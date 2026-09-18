import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AgreementsService } from '../agreement/agreement.service';
import { SupplierService } from '../supplier/supplier.service';
import { TvBroadbandExtractionService } from './tv-broadband-extraction.service';
import { DashboardService } from '../dashboard/dashboard.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { ScbCoverageService } from '../brf-discovery/scb-coverage.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { MunicipalityDiscoverySummaryService } from '../municipality/municipality-discovery-summary.service';
import { ScbPopulationDiscoveryService } from '../brf-discovery/scb-population-discovery.service';
import { WebsiteReviewService } from '../search-discovery/website-review.service';
import { BrfCandidateService } from '../brf-discovery/brf-candidate.service';
import { BrfActivityMetricsService } from '../brf/brf-activity-metrics.service';
import {
  collectSourceIdsOwnedByBrfs,
  deleteSourcesByIds,
} from '../testing/test-source-cleanup';

/**
 * BRF-025D DEL 34: batch-executorn (DEL 2-6) mot en riktig, isolerad
 * databasfixtur - kompletterar de rena urvalstesterna i
 * tv-broadband-batch-selection.spec.ts (#1-4) med DB-integration
 * (dokumentstatus, DocumentText, faktisk extraktion) och täcker de
 * kvarvarande batch-specifika punkterna: redan analyserat dokument
 * dubblettskapar inte (#5), batch-idempotens (#6), OCR (#7) och
 * PDF_TEXT_LAYER (#8) fungerar båda som källa, samt att dashboarden
 * inte räknar ExtractedFinding (#16). Egen fixtur per test, städas i
 * afterAll (samma mönster som link-existing-specen).
 */

function uniqueName(label: string): string {
  return `Testkommun-025D-${label}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

describe('TvBroadbandExtractionService - batch-executor (BRF-025D)', () => {
  let prisma: PrismaService;
  let service: TvBroadbandExtractionService;
  let dashboardService: DashboardService;
  const createdBrfIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new TvBroadbandExtractionService(
      prisma,
      new AgreementsService(prisma),
      new SupplierService(prisma),
    );
    const scbCoverage = new ScbCoverageService(
      prisma,
      new ScbDiscrepancyService(prisma, null),
    );
    // BRF-072C: samma "aldrig anropad fejk"-mönster som dashboard.integration.spec.ts.
    const neverCalledScbPopulationDiscovery =
      {} as unknown as ScbPopulationDiscoveryService;
    dashboardService = new DashboardService(
      prisma,
      new BrfCompletenessService(prisma),
      scbCoverage,
      new MunicipalityDiscoverySummaryService(
        prisma,
        scbCoverage,
        neverCalledScbPopulationDiscovery,
      ),
      {} as unknown as WebsiteReviewService, // getSummary() (enda metoden som används här) rör aldrig websiteReview.
      {} as unknown as BrfCandidateService, // getSummary() rör aldrig brfCandidates.
      {} as unknown as BrfActivityMetricsService, // getSummary() rör aldrig activityMetrics (BRF-088, endast getOverview() gör det).
    );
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
    await prisma.$disconnect();
  }, 30000);

  async function createBrfWithReport(params: {
    fiscalYear: number | null;
    text: string;
    extractionMethod?: 'PDF_TEXT_LAYER' | 'OCR';
    status?: 'TEXT_EXTRACTED' | 'INDEXED' | 'OCR_REQUIRED';
  }) {
    const brf = await prisma.brf.create({
      data: {
        name: uniqueName('brf'),
        organisationNumber: `025D-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
      },
    });
    createdBrfIds.push(brf.id);

    const status = params.status ?? 'TEXT_EXTRACTED';
    const document = await prisma.document.create({
      data: {
        brfId: brf.id,
        documentType: 'ANNUAL_REPORT',
        title: `Testårsredovisning ${params.fiscalYear ?? 'okänt år'}`,
        fiscalYear: params.fiscalYear,
        originalFileName: 'test.pdf',
        storagePath: `test/025d-${Date.now()}-${Math.random()}.pdf`,
        fileHash: `hash-025d-${Date.now()}-${Math.random()}`,
        fileSizeBytes: 1000,
        mimeType: 'application/pdf',
        status,
      },
    });

    if (status !== 'OCR_REQUIRED') {
      await prisma.documentText.create({
        data: {
          documentId: document.id,
          pageNumber: 1,
          rawText: params.text,
          extractionMethod: params.extractionMethod ?? 'PDF_TEXT_LAYER',
        },
      });
    }

    return { brfId: brf.id, documentId: document.id };
  }

  it('#1/#2/#3: väljer 2025 (inte 2024/2023) när en BRF har flera årsredovisningar', async () => {
    const brf = await prisma.brf.create({
      data: {
        name: uniqueName('brf-multi'),
        organisationNumber: `025D-multi-${Date.now()}`,
      },
    });
    createdBrfIds.push(brf.id);

    for (const fiscalYear of [2023, 2024, 2025]) {
      await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          title: `AR ${fiscalYear}`,
          fiscalYear,
          originalFileName: 'test.pdf',
          storagePath: `test/025d-multi-${fiscalYear}-${Math.random()}.pdf`,
          fileHash: `hash-025d-multi-${fiscalYear}-${Math.random()}`,
          fileSizeBytes: 1000,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
    }

    const { targets, excluded } = await service.resolveBatchTargets({
      brfIds: [brf.id],
    });
    expect(excluded).toHaveLength(0);
    expect(targets).toHaveLength(1);
    expect(targets[0].fiscalYear).toBe(2025);
  });

  it('#4: en BRF med endast en årsredovisning äldre än 2023 exkluderas från huvudbatchen', async () => {
    const { brfId } = await createBrfWithReport({
      fiscalYear: 2020,
      text: 'Föreningen har bredband via Testleverantören.',
    });

    const { targets, excluded } = await service.resolveBatchTargets({
      brfIds: [brfId],
    });
    expect(targets).toHaveLength(0);
    expect(excluded).toHaveLength(1);
    expect(excluded[0].reason).toMatch(/2023-2025/);
  });

  it('#5: ett redan analyserat dokument skapar inga dubbletter vid en ny batchkörning', async () => {
    const { brfId, documentId } = await createBrfWithReport({
      fiscalYear: 2025,
      text: 'Föreningen har gruppavtal med Testleverantören för bredband.',
    });

    const first = await service.runBatch({ documentIds: [documentId] });
    expect(first.totalCreated).toBeGreaterThan(0);
    const createdOnFirstRun = first.totalCreated;

    const second = await service.runBatch({ documentIds: [documentId] });
    expect(second.totalCreated).toBe(0);
    expect(second.totalSkippedDuplicates).toBe(createdOnFirstRun);

    const count = await prisma.extractedFinding.count({ where: { brfId } });
    expect(count).toBe(createdOnFirstRun);
  });

  it('#6: batch-executorn är idempotent över brfIds-vägen (2 körningar ger samma slutresultat)', async () => {
    const { brfId } = await createBrfWithReport({
      fiscalYear: 2025,
      text: 'Föreningen har kabel-TV via Testleverantören, tv-paketet Bas.',
    });

    const run1 = await service.runBatch({ brfIds: [brfId] });
    const run2 = await service.runBatch({ brfIds: [brfId] });

    expect(run1.totalCreated).toBeGreaterThan(0);
    expect(run2.totalCreated).toBe(0);
    expect(run2.totalSkippedDuplicates).toBe(run1.totalCreated);
  });

  it('#7: extraktion fungerar mot en OCR-källa (extractionMethod=OCR)', async () => {
    const { documentId, brfId } = await createBrfWithReport({
      fiscalYear: 2025,
      text: 'Fastigheten har fiber ansluten till fastigheten och öppet nät.',
      extractionMethod: 'OCR',
    });

    const result = await service.runBatch({ documentIds: [documentId] });
    expect(result.totalCreated).toBeGreaterThan(0);
    const findings = await prisma.extractedFinding.findMany({
      where: { brfId },
    });
    expect(findings.length).toBeGreaterThan(0);
  });

  it('#8: extraktion fungerar mot en PDF_TEXT_LAYER-källa', async () => {
    const { documentId, brfId } = await createBrfWithReport({
      fiscalYear: 2025,
      text: 'IMD el och bredband ingår också.',
      extractionMethod: 'PDF_TEXT_LAYER',
    });

    const result = await service.runBatch({ documentIds: [documentId] });
    expect(result.totalCreated).toBeGreaterThan(0);
    const findings = await prisma.extractedFinding.findMany({
      where: { brfId },
    });
    expect(findings.length).toBeGreaterThan(0);
  });

  it('dokument utan extraherad text (OCR_REQUIRED) exkluderas med förklarande orsak, ingen OCR körs', async () => {
    const { documentId } = await createBrfWithReport({
      fiscalYear: 2024,
      text: '',
      status: 'OCR_REQUIRED',
    });

    const { targets, excluded } = await service.resolveBatchTargets({
      documentIds: [documentId],
    });
    expect(targets).toHaveLength(0);
    expect(excluded).toHaveLength(1);
    expect(excluded[0].reason).toMatch(/saknar extraherad text/);
  });

  it('#16: dashboardens TV/bredband-räknare ökar INTE av en väntande ExtractedFinding utan godkänd tjänst', async () => {
    const before = await dashboardService.getSummary();

    const { documentId } = await createBrfWithReport({
      fiscalYear: 2025,
      text: 'Föreningen har gruppavtal med Testleverantören för bredband.',
    });
    const result = await service.runBatch({ documentIds: [documentId] });
    expect(result.totalCreated).toBeGreaterThan(0);

    const after = await dashboardService.getSummary();
    expect(after.tvBroadband.brfWithTv).toBe(before.tvBroadband.brfWithTv);
    expect(after.tvBroadband.brfWithBroadband).toBe(
      before.tvBroadband.brfWithBroadband,
    );
    expect(after.tvBroadband.brfWithBoth).toBe(before.tvBroadband.brfWithBoth);
  });
});
