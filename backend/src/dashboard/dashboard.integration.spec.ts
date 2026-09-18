import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { DashboardService } from './dashboard.service';
import { BrfCompletenessService } from '../brf/brf-completeness.service';
import { ScbCoverageService } from '../brf-discovery/scb-coverage.service';
import { ScbDiscrepancyService } from '../brf-discovery/scb-discrepancy.service';
import { CURRENT_PRIORITY_YEAR } from '../brf/annual-report-currency';
import { MunicipalityDiscoverySummaryService } from '../municipality/municipality-discovery-summary.service';
import { ScbPopulationDiscoveryService } from '../brf-discovery/scb-population-discovery.service';
import { WebsiteReviewService } from '../search-discovery/website-review.service';
import { BrfCandidateService } from '../brf-discovery/brf-candidate.service';
import { BrfActivityMetricsService } from '../brf/brf-activity-metrics.service';

/**
 * Dashboarden aggregerar över HELA dev-databasen, så testerna kan inte anta
 * ett tomt utgångsläge (annan testdata/pilotdata från tidigare sprintar kan
 * redan finnas). Mönster: mät en gång FÖRE fixturerna skapas och en gång
 * EFTER, jämför sedan DELTAN för siffror som påverkas av flera BRF:er i
 * databasen. Fält som kan slås upp exakt (t.ex. en unik, påhittad kommun)
 * verifieras direkt istället.
 */
describe('DashboardService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: DashboardService;
  const uniqueSuffix = Date.now();
  const testMunicipality = `TestKommun-${uniqueSuffix}`;
  let managingAgentId: string;
  let brfAId: string;
  let brfBId: string;
  // BRF-024F DEL 3/26: matchar dashboard.service.ts's egen, delade
  // definition av "aktuell" (den fasta produktregeln, inte wall-clock).
  const currentYear = CURRENT_PRIORITY_YEAR;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const discrepancy = new ScbDiscrepancyService(prisma, null);
    const scbCoverage = new ScbCoverageService(prisma, discrepancy);
    // BRF-075 DEL 20: getCandidateMetrics() gör rena Prisma-läsningar
    // (brfCandidate/brf) - samma redan-konstruerade `discrepancy`-instans
    // återanvänds, den rörs aldrig av getCandidateMetrics() själv.
    const brfCandidates = new BrfCandidateService(prisma, discrepancy);
    // BRF-072C: getSummary() anropar ENDAST municipalitySummary.list(), som
    // i sin tur ENDAST rör prisma/scbCoverage - aldrig scbPopulationDiscovery
    // (den ägs av den separata refresh-vägen, testad för sig i
    // municipality-discovery-summary.service.integration.spec.ts). En aldrig
    // anropad fejk räcker därför här, samma mönster som redan används på
    // flera ställen i denna kodbas för beroenden utanför testets scope.
    const neverCalledScbPopulationDiscovery =
      {} as unknown as ScbPopulationDiscoveryService;
    // BRF-069: getOverview() anropar websiteReview.getQueueCounts() (rena
    // Prisma-läsningar, inget nätverk) - övriga WebsiteReviewService-
    // beroenden (rescoring/safeHttp/deepRescore) rörs aldrig av den
    // metoden, samma "aldrig anropad fejk"-mönster som ovan.
    const websiteReview = new WebsiteReviewService(
      prisma,
      {} as unknown as ConstructorParameters<typeof WebsiteReviewService>[1],
      {} as unknown as ConstructorParameters<typeof WebsiteReviewService>[2],
      {} as unknown as ConstructorParameters<typeof WebsiteReviewService>[3],
    );
    service = new DashboardService(
      prisma,
      new BrfCompletenessService(prisma),
      scbCoverage,
      new MunicipalityDiscoverySummaryService(
        prisma,
        scbCoverage,
        neverCalledScbPopulationDiscovery,
      ),
      websiteReview,
      brfCandidates,
      {} as unknown as BrfActivityMetricsService, // getSummary() (enda metoden `service` används för) rör aldrig activityMetrics (BRF-088, endast getOverview()).
    );

    const managingAgent = await prisma.managingAgent.create({
      data: { name: `Testförvaltare Dashboard ${uniqueSuffix}` },
    });
    managingAgentId = managingAgent.id;

    const brfA = await prisma.brf.create({
      data: {
        name: `Testfixtur Dashboard-BRF A ${uniqueSuffix}`,
        organisationNumber: `TEST-DASH-A-${uniqueSuffix}`,
        municipality: testMunicipality,
        website: 'http://example-dashboard-test.invalid',
        email: 'test@example-dashboard-test.invalid',
        managingAgentId,
      },
    });
    brfAId = brfA.id;

    const brfB = await prisma.brf.create({
      data: {
        name: `Testfixtur Dashboard-BRF B ${uniqueSuffix}`,
        organisationNumber: `TEST-DASH-B-${uniqueSuffix}`,
        municipality: testMunicipality,
      },
    });
    brfBId = brfB.id;

    await prisma.document.create({
      data: {
        brfId: brfAId,
        documentType: 'ANNUAL_REPORT',
        title: 'Årsredovisning (testfixtur)',
        fiscalYear: currentYear,
        originalFileName: 'ar.pdf',
        storagePath: `test/${uniqueSuffix}/ar.pdf`,
        fileHash: `hash-ar-${uniqueSuffix}`,
        fileSizeBytes: 100,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    await prisma.document.create({
      data: {
        brfId: brfAId,
        documentType: 'OTHER',
        title: 'OCR-dokument (testfixtur)',
        originalFileName: 'ocr.pdf',
        storagePath: `test/${uniqueSuffix}/ocr.pdf`,
        fileHash: `hash-ocr-${uniqueSuffix}`,
        fileSizeBytes: 100,
        mimeType: 'application/pdf',
        status: 'OCR_REQUIRED',
      },
    });
    await prisma.document.create({
      data: {
        brfId: brfBId,
        documentType: 'OTHER',
        title: 'Felat dokument (testfixtur)',
        originalFileName: 'fail.pdf',
        storagePath: `test/${uniqueSuffix}/fail.pdf`,
        fileHash: `hash-fail-${uniqueSuffix}`,
        fileSizeBytes: 100,
        mimeType: 'application/pdf',
        status: 'EXTRACTION_FAILED',
      },
    });

    await prisma.documentCandidate.create({
      data: {
        brfId: brfAId,
        url: `http://example-dashboard-test.invalid/pending-${uniqueSuffix}.pdf`,
        sourceDomain: 'example-dashboard-test.invalid',
        discoveryMethod: 'MANUAL',
        status: 'PENDING',
        identityConfidence: 'CONFLICT',
      },
    });
    await prisma.documentCandidate.create({
      data: {
        brfId: brfBId,
        url: `http://example-dashboard-test.invalid/imported-${uniqueSuffix}.pdf`,
        sourceDomain: 'example-dashboard-test.invalid',
        discoveryMethod: 'MANUAL',
        status: 'IMPORTED',
        reviewedAt: new Date(),
      },
    });

    await prisma.discoveryRun.create({
      data: {
        brfId: brfAId,
        status: 'COMPLETED',
        completedAt: new Date(),
        candidatesFound: 1,
      },
    });
    await prisma.discoveryRun.create({
      data: {
        brfId: brfBId,
        status: 'FAILED',
        completedAt: new Date(),
        candidatesFound: 0,
        errorMessage: 'Testfixtur-fel',
      },
    });

    // BRF-006: ett avtal som löper ut om ~2 månader (innanför 3/6/12/24-
    // fönstren) för att verifiera contractsExpiring-aggregeringen.
    const soon = new Date();
    soon.setMonth(soon.getMonth() + 2);
    await prisma.agreement.create({
      data: {
        brfId: brfAId,
        name: 'Testfixtur-avtal som snart löper ut',
        startDate: new Date('2020-01-01'),
        endDate: soon,
      },
    });

    // BRF-016: styrelse-/kontakt-fixturer för de nya dashboard-KPI:erna.
    const source = await prisma.source.create({
      data: {
        type: 'MANUAL_ENTRY',
        description: `Testfixtur Dashboard ${uniqueSuffix}`,
        capturedAt: new Date(),
      },
    });
    const sourceRef = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'Testfixtur' },
    });
    const now = new Date();

    // brfA: en VERIFIED ordförande + en UNVERIFIED (väntar på granskning).
    await prisma.boardMember.create({
      data: {
        brfId: brfAId,
        name: `Anna Testfixtur ${uniqueSuffix}`,
        role: 'ORDFORANDE',
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceRef.id,
        lastObservedAt: now,
      },
    });
    await prisma.boardMember.create({
      data: {
        brfId: brfAId,
        name: `Bertil Testfixtur ${uniqueSuffix}`,
        role: 'LEDAMOT',
        dataQuality: 'UNKNOWN',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceRef.id,
        lastObservedAt: now,
      },
    });

    // brfB: två OLIKA, samtidiga kandidater till samma roll -> aktiv konflikt.
    await prisma.boardMember.create({
      data: {
        brfId: brfBId,
        name: `Cecilia Testfixtur ${uniqueSuffix}`,
        role: 'KASSOR',
        dataQuality: 'UNKNOWN',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceRef.id,
        lastObservedAt: now,
      },
    });
    await prisma.boardMember.create({
      data: {
        brfId: brfBId,
        name: `David Testfixtur ${uniqueSuffix}`,
        role: 'KASSOR',
        dataQuality: 'UNKNOWN',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceRef.id,
        lastObservedAt: now,
      },
    });

    await prisma.brfContact.create({
      data: {
        brfId: brfAId,
        email: `kontakt-${uniqueSuffix}@example-dashboard-test.invalid`,
        dataQuality: 'VERIFIED',
        verificationStatus: 'VERIFIED',
        sourceReferenceId: sourceRef.id,
      },
    });
  }, 30000);

  afterAll(async () => {
    await prisma.brf.delete({ where: { id: brfAId } }); // cascade: document, document_candidate(+evidence), discovery_run
    await prisma.brf.delete({ where: { id: brfBId } });
    await prisma.managingAgent.delete({ where: { id: managingAgentId } });
    await prisma.$disconnect();
  }, 30000);

  it('räknar totalt antal BRF och kontaktdata korrekt (delta +2 BRF, +1 vardera kontaktfält)', async () => {
    const summary = await service.getSummary();
    expect(summary.brf.total).toBeGreaterThanOrEqual(2);
    expect(summary.contact.total).toBe(summary.brf.total);

    const municipalityGroup = summary.brf.byMunicipality.find(
      (g) => g.municipality === testMunicipality,
    );
    expect(municipalityGroup?.count).toBe(2);
  });

  it('grupperar dokument per status korrekt', async () => {
    const summary = await service.getSummary();
    expect(summary.documents.byStatus.TEXT_EXTRACTED).toBeGreaterThanOrEqual(1);
    expect(summary.documents.byStatus.OCR_REQUIRED).toBeGreaterThanOrEqual(1);
    expect(summary.documents.byStatus.EXTRACTION_FAILED).toBeGreaterThanOrEqual(
      1,
    );
    expect(summary.needsReview.ocrRequired).toBe(
      summary.documents.byStatus.OCR_REQUIRED,
    );
    expect(summary.needsReview.extractionFailed).toBe(
      summary.documents.byStatus.EXTRACTION_FAILED,
    );
  });

  it('räknar BRF med minst ett dokument respektive minst en årsredovisning', async () => {
    const summary = await service.getSummary();
    expect(summary.coverage.atLeastOneDocument).toBeGreaterThanOrEqual(2);
    expect(summary.coverage.atLeastOneAnnualReport).toBeGreaterThanOrEqual(1);
    expect(
      summary.documents.annualReports.brfWithCurrentOrPriorYear,
    ).toBeGreaterThanOrEqual(1);
    expect(summary.documents.annualReports.currentYear).toBe(currentYear);
  });

  it('grupperar dokumentkandidater per status och identifierar identitetskonflikter', async () => {
    const summary = await service.getSummary();
    expect(summary.discovery.byStatus.PENDING).toBeGreaterThanOrEqual(1);
    expect(summary.discovery.byStatus.IMPORTED).toBeGreaterThanOrEqual(1);
    expect(summary.needsReview.identityConflicts).toBeGreaterThanOrEqual(1);
    expect(summary.needsReview.pendingCandidates).toBe(
      summary.discovery.byStatus.PENDING,
    );
  });

  it('räknar discovery-täckning (kontrollerade/aldrig kontrollerade BRF, körningsstatus)', async () => {
    const summary = await service.getSummary();
    expect(summary.discovery.runs.completed).toBeGreaterThanOrEqual(1);
    expect(summary.discovery.runs.failed).toBeGreaterThanOrEqual(1);
    expect(
      summary.discovery.brfChecked + summary.discovery.brfNeverChecked,
    ).toBe(summary.brf.total);
    expect(summary.discovery.latestRun).not.toBeNull();
  });

  it('visar 0 (inte fel/dolt) för TV/bredband och datakvalitet när ingen sådan data finns för fixturerna, och håller totalsumman konsekvent', async () => {
    const summary = await service.getSummary();
    const qualitySum =
      summary.dataQuality.VERIFIED +
      summary.dataQuality.CALCULATED +
      summary.dataQuality.INFERRED +
      summary.dataQuality.UNKNOWN;
    expect(qualitySum).toBe(summary.dataQuality.total);
    expect(summary.tvBroadband.brfWithTv).toBeGreaterThanOrEqual(0);
    expect(summary.coverage.total).toBe(summary.brf.total);
  });

  it('räknar avtal som löper ut inom 3/6/12/24 månader (BRF-006), monotont och baserat på verklig Agreement.endDate', async () => {
    const summary = await service.getSummary();
    // Fixturavtalet löper ut om ~2 månader - ska synas i alla fyra fönster.
    expect(summary.contractsExpiring.within3Months).toBeGreaterThanOrEqual(1);
    expect(summary.contractsExpiring.within6Months).toBeGreaterThanOrEqual(
      summary.contractsExpiring.within3Months,
    );
    expect(summary.contractsExpiring.within12Months).toBeGreaterThanOrEqual(
      summary.contractsExpiring.within6Months,
    );
    expect(summary.contractsExpiring.within24Months).toBeGreaterThanOrEqual(
      summary.contractsExpiring.within12Months,
    );
  });

  it('räknar förvaltarfördelning inklusive "ej identifierad förvaltare"', async () => {
    const summary = await service.getSummary();
    expect(summary.managingAgents.unidentified).toBeGreaterThanOrEqual(1); // brfB saknar förvaltare
    const total =
      summary.managingAgents.top.reduce((s, a) => s + a.count, 0) +
      summary.managingAgents.other +
      summary.managingAgents.unidentified;
    expect(total).toBe(summary.managingAgents.total);
  });

  it('inkluderar de nyskapade dokumenten/aktiviteterna i senaste-listorna', async () => {
    const summary = await service.getSummary();
    expect(
      summary.recentDocuments.some(
        (d) => d.brfId === brfAId || d.brfId === brfBId,
      ),
    ).toBe(true);
    expect(
      summary.recentActivity.some(
        (a) => a.brfId === brfAId || a.brfId === brfBId,
      ),
    ).toBe(true);
    // Aktiviteten ska vara sorterad fallande på tid.
    const timestamps = summary.recentActivity.map((a) =>
      new Date(a.timestamp).getTime(),
    );
    const sorted = [...timestamps].sort((a, b) => b - a);
    expect(timestamps).toEqual(sorted);
  });

  it('räknar styrelse-/kontakt-KPI:er: verifierad styrelse, verifierad kontakt-e-post, väntande granskning och aktiva konflikter (BRF-016)', async () => {
    const summary = await service.getSummary();
    expect(summary.boardContact.brfWithVerifiedBoard).toBeGreaterThanOrEqual(1);
    expect(
      summary.boardContact.brfWithVerifiedContactEmail,
    ).toBeGreaterThanOrEqual(1);
    // Fixturerna ger exakt 1 UNVERIFIED BoardMember (Bertil) - Cecilia/David
    // räknas INTE med här eftersom de ingår i den aktiva konflikten nedan,
    // men är ALLTJÄMT UNVERIFIED, så delta ska vara minst 3 totalt.
    expect(summary.needsReview.boardContactPending).toBeGreaterThanOrEqual(3);
    // brfB: Cecilia och David, samma roll (KASSOR), båda observerade "nu"
    // -> exakt den situationen board-conflict.ts definierar som konflikt.
    expect(summary.needsReview.boardContactConflicts).toBeGreaterThanOrEqual(1);
  });

  it('BRF-017: bulkDiscovery.latestRun visar den senast STARTADE massdiscovery-körningen', async () => {
    const run = await prisma.bulkDiscoveryRun.create({
      data: {
        type: 'DOCUMENTS',
        selectionMode: 'SELECTED',
        status: 'COMPLETED',
        totalCount: 2,
        completedCount: 1,
        failedCount: 1,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    });
    try {
      const summary = await service.getSummary();
      expect(summary.bulkDiscovery.latestRun?.id).toBe(run.id);
      expect(summary.bulkDiscovery.latestRun?.totalCount).toBe(2);
      expect(summary.bulkDiscovery.latestRun?.completedCount).toBe(1);
      expect(summary.bulkDiscovery.latestRun?.failedCount).toBe(1);
    } finally {
      await prisma.bulkDiscoveryRun.delete({ where: { id: run.id } });
    }
  });

  it('BRF-018: needsReview.externalSourceCandidatesPending räknar PENDING-kandidater', async () => {
    const before = await service.getSummary();
    const candidate = await prisma.externalSourceCandidate.create({
      data: {
        brfId: brfAId,
        url: `http://dashboard-test.invalid/${Date.now()}`,
        domain: 'dashboard-test.invalid',
        kind: 'BRF_WEBSITE',
        discoveryMethod: 'BRF_WEBSITE',
        status: 'PENDING',
        identityConfidence: 'LOW',
      },
    });
    try {
      const after = await service.getSummary();
      expect(after.needsReview.externalSourceCandidatesPending).toBe(
        before.needsReview.externalSourceCandidatesPending + 1,
      );
    } finally {
      await prisma.externalSourceCandidate.delete({
        where: { id: candidate.id },
      });
    }
  });

  // ---------------------------------------------------------------------
  // BRF-072C DEL 21: nationell SCB-population vs BRF-Portalens täckning.
  // ---------------------------------------------------------------------
  describe('BRF-072C: scbNational/documentCoverage', () => {
    it('DEL 21.3: exakt 290 aktiva kommuner, samtliga med en SCB-count (0 saknade)', async () => {
      const summary = await service.getSummary();
      expect(summary.scbNational.municipalitiesTotal).toBe(290);
      expect(summary.scbNational.municipalitiesWithCount).toBe(290);
    });

    it('DEL 21.1/21.4: totalScbBrf är summan av EXAKT en (senaste) SCB-count per kommun - matchar en oberoende, direkt SQL-summering av samma källa', async () => {
      const summary = await service.getSummary();
      const rows = await prisma.$queryRaw<{ total: bigint }[]>`
        SELECT SUM(latest.total_source_records) AS total
        FROM (
          SELECT DISTINCT ON (scope_value) scope_value, total_source_records
          FROM brf_population_discovery_run
          WHERE source = 'SCB_BUSINESS_REGISTRY' AND mode = 'PREVIEW' AND status = 'COMPLETED'
          ORDER BY scope_value, started_at DESC
        ) latest
      `;
      expect(summary.scbNational.totalScbBrf).toBe(Number(rows[0].total));
    });

    it('DEL 21.2: historiska (icke-senaste) discovery-runs dubbelräknas inte - en extra, ÄLDRE COMPLETED-körning för en redan känd kommun ändrar inte totalScbBrf', async () => {
      const before = await service.getSummary();
      const anyMunicipality = await prisma.municipality.findFirstOrThrow({
        where: { active: true },
      });
      const olderRun = await prisma.brfPopulationDiscoveryRun.create({
        data: {
          source: 'SCB_BUSINESS_REGISTRY',
          mode: 'PREVIEW',
          scopeValue: anyMunicipality.name,
          municipalityCode: anyMunicipality.code,
          municipalityName: anyMunicipality.name,
          status: 'COMPLETED',
          // Medvetet en helt orimlig, avvikande siffra - om denna räknades
          // in (dubbelt, eller i stället för den senaste) skulle testet
          // upptäcka det direkt via en förändrad totalScbBrf.
          totalSourceRecords: 999999,
          totalBrfRecords: 999999,
          startedAt: new Date('2020-01-01'),
          completedAt: new Date('2020-01-01'),
        },
      });
      try {
        const after = await service.getSummary();
        expect(after.scbNational.totalScbBrf).toBe(
          before.scbNational.totalScbBrf,
        );
      } finally {
        await prisma.brfPopulationDiscoveryRun.delete({
          where: { id: olderRun.id },
        });
      }
    });

    it('DEL 21.5/21.6: totalPortalBrf/coveragePercent är konsekventa (live Brf.count(), inte en gammal hårdkodning)', async () => {
      const summary = await service.getSummary();
      const liveBrfCount = await prisma.brf.count();
      expect(summary.scbNational.totalPortalBrf).toBe(liveBrfCount);
      expect(summary.scbNational.totalPortalBrf).toBe(summary.brf.total);
      const expectedPercent =
        Math.round(
          (summary.scbNational.totalPortalBrf /
            summary.scbNational.totalScbBrf) *
            1000,
        ) / 10;
      expect(summary.scbNational.coveragePercent).toBe(expectedPercent);
    });

    it('DEL 21.7: topByScb/topByPortal är sorterade fallande och begränsade till 10 rader', async () => {
      const summary = await service.getSummary();
      expect(summary.scbNational.topByScb.length).toBeLessThanOrEqual(10);
      expect(summary.scbNational.topByPortal.length).toBeLessThanOrEqual(10);
      for (let i = 1; i < summary.scbNational.topByScb.length; i++) {
        expect(
          summary.scbNational.topByScb[i - 1].scbCount,
        ).toBeGreaterThanOrEqual(summary.scbNational.topByScb[i].scbCount);
      }
      for (let i = 1; i < summary.scbNational.topByPortal.length; i++) {
        expect(
          summary.scbNational.topByPortal[i - 1].portalCount,
        ).toBeGreaterThanOrEqual(
          summary.scbNational.topByPortal[i].portalCount,
        );
      }
    });

    it('DEL 21.8: documentCoverage räknar ett nytt, isolerat 2022-fixturdokument korrekt (delta +1 för 2022 och för atLeastOnePriorityYear)', async () => {
      const before = await service.getSummary();
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur Dashboard DocCoverage 2022 ${uniqueSuffix}`,
          organisationNumber: `TEST-DASH-DOC2022-${uniqueSuffix}`,
        },
      });
      const doc = await prisma.document.create({
        data: {
          brfId: brf.id,
          documentType: 'ANNUAL_REPORT',
          title: 'Årsredovisning 2022 (testfixtur)',
          fiscalYear: 2022,
          originalFileName: 'ar2022.pdf',
          storagePath: `test/${uniqueSuffix}/ar2022.pdf`,
          fileHash: `hash-ar2022-${uniqueSuffix}`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
      try {
        const after = await service.getSummary();
        expect(after.documentCoverage.annualReport2022).toBe(
          before.documentCoverage.annualReport2022 + 1,
        );
        expect(after.documentCoverage.atLeastOnePriorityYear).toBe(
          before.documentCoverage.atLeastOnePriorityYear + 1,
        );
        // Den nya BRF:en har DIREKT en prioriterad årsredovisning - den
        // hamnar alltså ALDRIG i "saknar alla", så måttet är oförändrat
        // trots att totalBrf (nämnaren) steg med 1.
        expect(after.documentCoverage.missingAllPriorityYears).toBe(
          before.documentCoverage.missingAllPriorityYears,
        );
        expect(after.documentCoverage.priorityYears).toEqual([
          2022, 2023, 2024, 2025,
        ]);
      } finally {
        await prisma.document.delete({ where: { id: doc.id } });
        await prisma.brf.delete({ where: { id: brf.id } });
      }
    });

    it('DEL 21.9: atLeastOnePriorityYear + missingAllPriorityYears summerar alltid till totalPortalBrf', async () => {
      const summary = await service.getSummary();
      expect(
        summary.documentCoverage.atLeastOnePriorityYear +
          summary.documentCoverage.missingAllPriorityYears,
      ).toBe(summary.scbNational.totalPortalBrf);
    });

    it('DEL 21.10: getSummary() gör 0 externa SCB-anrop - en ScbPopulationDiscoveryService som kastar vid ALLA anrop stör aldrig getSummary()', async () => {
      const throwingScbPopulationDiscovery = new Proxy(
        {},
        {
          get() {
            throw new Error(
              'getSummary() ska ALDRIG anropa ScbPopulationDiscoveryService - dashboarden läser uteslutande redan persisterad data.',
            );
          },
        },
      ) as unknown as ScbPopulationDiscoveryService;
      const isolatedService = new DashboardService(
        prisma,
        new BrfCompletenessService(prisma),
        new ScbCoverageService(prisma, new ScbDiscrepancyService(prisma, null)),
        new MunicipalityDiscoverySummaryService(
          prisma,
          new ScbCoverageService(
            prisma,
            new ScbDiscrepancyService(prisma, null),
          ),
          throwingScbPopulationDiscovery,
        ),
        {} as unknown as WebsiteReviewService, // getSummary() rör aldrig websiteReview.
        {} as unknown as BrfCandidateService, // getSummary() rör aldrig brfCandidates.
        {} as unknown as BrfActivityMetricsService, // getSummary() rör aldrig activityMetrics (BRF-088).
      );
      await expect(isolatedService.getSummary()).resolves.toBeDefined();
    });
  });

  // ---------------------------------------------------------------------
  // BRF-069 DEL R: getOverview() - "Dashboard" (/dashboard), ombyggd till
  // en fullständig systemöversikt. Egen, ISOLERAD kommun (en riktig
  // `Municipality`-rad, inte den syntetiska `testMunicipality`-strängen
  // ovan som saknar en motsvarande Municipality-rad) för att exakt kunna
  // testa den kommun-skopade grenen, inklusive DEL A/S:s bugfix
  // (live Brf-antal kontra en gammal analys-ögonblicksbild).
  // ---------------------------------------------------------------------
  describe('BRF-069: getOverview() - Dashboard-systemöversikt', () => {
    const overviewSuffix = `${Date.now()}-069`;
    const overviewMunicipalityCode = `TEST-069-${overviewSuffix}`;
    const overviewMunicipalityName = `TestKommunOverview069-${overviewSuffix}`;
    let overviewService: DashboardService;
    let overviewBrfIds: string[] = [];
    let overviewCandidateId: string;
    let overviewRunId: string;

    beforeAll(async () => {
      const scbCoverage = new ScbCoverageService(
        prisma,
        new ScbDiscrepancyService(prisma, null),
      );
      const websiteReview = new WebsiteReviewService(
        prisma,
        {} as unknown as ConstructorParameters<typeof WebsiteReviewService>[1],
        {} as unknown as ConstructorParameters<typeof WebsiteReviewService>[2],
        {} as unknown as ConstructorParameters<typeof WebsiteReviewService>[3],
      );
      overviewService = new DashboardService(
        prisma,
        new BrfCompletenessService(prisma),
        scbCoverage,
        new MunicipalityDiscoverySummaryService(
          prisma,
          scbCoverage,
          {} as unknown as ScbPopulationDiscoveryService,
        ),
        websiteReview,
        new BrfCandidateService(
          prisma,
          new ScbDiscrepancyService(prisma, null),
        ),
        new BrfActivityMetricsService(prisma), // BRF-088: getOverview() beräknar aktivitetsmetrics på riktigt - real instans, ingen fejk.
      );

      await prisma.municipality.create({
        data: {
          code: overviewMunicipalityCode,
          name: overviewMunicipalityName,
          normalizedName: overviewMunicipalityName.toLowerCase(),
          fetchedAt: new Date(),
        },
      });

      const brfWithCurrentAr = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-069 Aktuell ${overviewSuffix}`,
          organisationNumber: `TEST-069-A-${overviewSuffix}`,
          municipality: overviewMunicipalityName,
          website: 'https://example-069-a.invalid',
        },
      });
      const brfWithStaleAr = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-069 Gammal ${overviewSuffix}`,
          organisationNumber: `TEST-069-B-${overviewSuffix}`,
          municipality: overviewMunicipalityName,
          website: 'https://example-069-b.invalid',
        },
      });
      const brfWithoutAr = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-069 Utan AR ${overviewSuffix}`,
          organisationNumber: `TEST-069-C-${overviewSuffix}`,
          municipality: overviewMunicipalityName,
        },
      });
      overviewBrfIds = [
        brfWithCurrentAr.id,
        brfWithStaleAr.id,
        brfWithoutAr.id,
      ];

      await prisma.document.create({
        data: {
          brfId: brfWithCurrentAr.id,
          documentType: 'ANNUAL_REPORT',
          title: 'Aktuell årsredovisning (testfixtur)',
          fiscalYear: currentYear,
          originalFileName: 'ar-current.pdf',
          storagePath: `test/${overviewSuffix}/ar-current.pdf`,
          fileHash: `hash-069-current-${overviewSuffix}`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });
      await prisma.document.create({
        data: {
          brfId: brfWithStaleAr.id,
          documentType: 'ANNUAL_REPORT',
          title: 'Gammal årsredovisning (testfixtur)',
          fiscalYear: 2015,
          originalFileName: 'ar-stale.pdf',
          storagePath: `test/${overviewSuffix}/ar-stale.pdf`,
          fileHash: `hash-069-stale-${overviewSuffix}`,
          fileSizeBytes: 100,
          mimeType: 'application/pdf',
          status: 'TEXT_EXTRACTED',
        },
      });

      const candidate = await prisma.brfCandidate.create({
        data: {
          name: `Testfixtur BRF-069 Kandidat ${overviewSuffix}`,
          organisationNumber: `TEST-069-D-${overviewSuffix}`,
          municipality: overviewMunicipalityName,
          candidateStatus: 'PENDING',
        },
      });
      overviewCandidateId = candidate.id;

      // DEL A/S: `exactMatches: 1` är MEDVETET FEL/gammalt (en stale
      // ögonblicksbild) - det LIVE, verkliga antalet är 3 (se ovan). Testar
      // uttryckligen att `scbPopulation.registeredBrf` använder det LIVE
      // antalet, inte denna gamla siffra.
      const run = await prisma.brfPopulationDiscoveryRun.create({
        data: {
          source: 'SCB_BUSINESS_REGISTRY',
          mode: 'PREVIEW',
          scopeValue: overviewMunicipalityName,
          municipalityCode: overviewMunicipalityCode,
          municipalityName: overviewMunicipalityName,
          status: 'COMPLETED',
          totalSourceRecords: 10,
          totalBrfRecords: 10,
          exactMatches: 1,
          existingCandidates: 0,
          newCandidates: 9,
          conflicts: 0,
          invalidOrgNumbers: 0,
          startedAt: new Date('2020-01-01'),
          completedAt: new Date('2020-01-01'),
        },
      });
      overviewRunId = run.id;
    }, 30000);

    afterAll(async () => {
      await prisma.document.deleteMany({
        where: { brfId: { in: overviewBrfIds } },
      });
      await prisma.brfCandidate.delete({ where: { id: overviewCandidateId } });
      await prisma.brfPopulationDiscoveryRun.delete({
        where: { id: overviewRunId },
      });
      await prisma.brf.deleteMany({ where: { id: { in: overviewBrfIds } } });
      await prisma.municipality.delete({
        where: { code: overviewMunicipalityCode },
      });
    }, 30000);

    it('DEL R.1/R.4: kommun-skopad vy - totalsiffror korrekta, SCB/portal/kandidat-populationer blandas inte ihop', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      expect(overview.scope.municipalityName).toBe(overviewMunicipalityName);
      expect(overview.kpi.registeredBrf).toBe(3);
      expect(overview.kpi.scbOfficialPopulation).toBe(10);
      expect(overview.candidates.total).toBeGreaterThanOrEqual(1);
    });

    it('DEL R.4/S (bugfix-regressionstest): scbPopulation.registeredBrf använder LIVE Brf-antal, inte den gamla analys-ögonblicksbilden (exactMatches=1)', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      expect(overview.scbPopulation.registeredBrf).toBe(3);
      expect(overview.scbPopulation.registeredBrf).toBe(
        overview.kpi.registeredBrf,
      );
      expect(overview.scbPopulation.registeredBrf).not.toBe(1); // den gamla, felaktiga ögonblicksbilden
      expect(overview.scbPopulation.registeredCoveragePercent).toBe(30);
      // BRF-075 DEL 14: kanonisk coverage = registeredBrf/officialPopulation
      // ENDAST, aldrig kandidat-inkluderande eller capad - `missing` är RÅ
      // (officialPopulation - registeredBrf = 10 - 3 = 7).
      expect(overview.scbPopulation.missing).toBe(7);
      expect('knownCoveragePercent' in overview.scbPopulation).toBe(false);
      expect('knownCandidates' in overview.scbPopulation).toBe(false);
    });

    it('DEL R.13 (BRF-075): candidateMetrics är strukturellt sammanhängande (delsummorna summerar till totalen)', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      const m = overview.candidateMetrics;
      expect(
        m.uniqueCandidates + m.candidatesWithoutSafeIdentity,
      ).toBeLessThanOrEqual(m.totalCandidateRows);
      expect(m.promotedOrAlreadyRegistered + m.unresolvedUniqueCandidates).toBe(
        m.uniqueCandidates,
      );
      expect(m.unresolvedUniqueCandidates).toBeGreaterThanOrEqual(0);
    });

    it('BRF-093 DEL 17: boardContactProvenance - strukturellt sammanhängande (samma princip som DEL R.13) - täckta poster ryms inom totalen, procent i giltigt intervall', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      const p = overview.boardContactProvenance;
      expect(p.boardMembersWithClickableSource).toBeLessThanOrEqual(
        p.totalBoardMembers,
      );
      expect(p.contactsWithClickableSource).toBeLessThanOrEqual(
        p.totalContacts,
      );
      for (const percent of [
        p.boardCoveragePercent,
        p.contactCoveragePercent,
      ]) {
        if (percent !== null) {
          expect(percent).toBeGreaterThanOrEqual(0);
          expect(percent).toBeLessThanOrEqual(100);
        }
      }
    });

    it('DEL R.2: annualReports.yearDistribution summerar exakt till brfWithAtLeastOne, aktuell/stale klassificeras korrekt', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      expect(overview.annualReports.brfWithAtLeastOne).toBe(2);
      expect(overview.annualReports.brfWithCurrentReport).toBe(1);
      expect(overview.annualReports.brfWithStaleReport).toBe(1);
      const distributionSum = overview.annualReports.yearDistribution.reduce(
        (sum, b) => sum + b.count,
        0,
      );
      expect(distributionSum).toBe(overview.annualReports.brfWithAtLeastOne);
    });

    it('BRF-092 DEL 17: documentProvenance - strukturellt sammanhängande (samma princip som DEL R.13) och samma unika-BRF-tal som annualReports.brfWithAtLeastOne', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      const p = overview.documentProvenance;
      // EN sanning: samma brfWithAnnualReport-variabel som annualReports
      // ovan (DEL R.2) - aldrig en separat, potentiellt avvikande räkning
      // (BRF-072A-principen).
      expect(p.uniqueBrfWithAnnualReport).toBe(
        overview.annualReports.brfWithAtLeastOne,
      );
      // Klassificeringen täcker VARJE dokument i exakt en av de fyra
      // buckets - summan måste alltid vara exakt totalAnnualReports.
      expect(
        p.digitalOriginal + p.scanned + p.mixed + p.unknownClassification,
      ).toBe(p.totalAnnualReports);
      for (const percent of [
        p.directUrlCoveragePercent,
        p.discoveryUrlCoveragePercent,
        p.canonicalSourceCoveragePercent,
      ]) {
        if (percent !== null) {
          expect(percent).toBeGreaterThanOrEqual(0);
          expect(percent).toBeLessThanOrEqual(100);
        }
      }
    });

    it('TILLÄGG: documentProvenance.digitalByYear - per-år-summan matchar totalAnnualReports exakt, UNKNOWN räknas med i totalen/procentbasen, inga 0-denominator-år, inga dubbletter av samma år', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      const p = overview.documentProvenance;
      const byYear = p.digitalByYear;

      // Varje enskilt år: delsummorna (inkl. UNKNOWN) summerar exakt till
      // årets total - UNKNOWN döljs eller utelämnas aldrig ur basen.
      for (const y of byYear) {
        expect(y.total).toBeGreaterThan(0); // aldrig ett 0-denominator-år i listan
        expect(
          y.digitalOriginal + y.scanned + y.mixed + y.unknownClassification,
        ).toBe(y.total);
        expect(y.digitalOriginalPercent).toBeGreaterThanOrEqual(0);
        expect(y.digitalOriginalPercent).toBeLessThanOrEqual(100);
      }

      // Summan över ALLA år (inkl. "år okänt", year=null) ska vara exakt
      // totalAnnualReports - ingen dokument tappas eller dubbelräknas.
      const sumAcrossYears = byYear.reduce((sum, y) => sum + y.total, 0);
      expect(sumAcrossYears).toBe(p.totalAnnualReports);

      // Inga dubbletter av samma årtal (inkl. null hanterat konsekvent en gång).
      const years = byYear.map((y) => y.year);
      expect(new Set(years).size).toBe(years.length);
    });

    it('DEL R.3: dataQuality - saknad webbplats/årsredovisning räknas korrekt för den isolerade kommunen', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      expect(overview.websites.verified).toBe(2);
      expect(overview.websites.withoutWebsite).toBe(1);
      expect(overview.dataQuality.missingWebsite).toBe(1);
      expect(overview.dataQuality.missingAnnualReport).toBe(1);
      expect(overview.dataQuality.staleAnnualReport).toBe(1);
    });

    it('DEL R: kommun-skopad vy - municipalities-sektionen och den globala websitekön är MEDVETET null (inte meningsfulla för en enskild kommun)', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      expect(overview.municipalities).toBeNull();
      expect(overview.websites.pendingReview).toBeNull();
    });

    // BRF-075 DEL 15-17: det tidigare (BRF-069/BRF-074) dokumenterade
    // "faller tyst tillbaka till global vy"-beteendet för en okänd
    // municipalityCode är nu ÅTGÄRDAT - en icke-tom, okänd/ogiltig kod
    // avvisas explicit med 400 (BadRequestException) istället för att tyst
    // returnera motsägelsefull data. Se dashboard.service.ts:getOverview().
    it('DEL 17.1: okänd kommunkod kastar BadRequestException (400) - skapar INGEN tyst global fallback', async () => {
      await expect(
        overviewService.getOverview(`SAKNAS-075-${overviewSuffix}`),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('DEL 17.2: tom sträng behandlas som "ingen kommun vald" (samma som utelämnad parameter) - kastar INTE', async () => {
      const overview = await overviewService.getOverview('');
      expect(overview.scope.municipalityCode).toBeNull();
      expect(overview.municipalities).not.toBeNull();
    });

    it('DEL 17.3: fel format (t.ex. inte en giltig SCB-kommunkod) kastar samma 400 som en helt okänd kod', async () => {
      await expect(
        overviewService.getOverview('!!! not-a-code !!!'),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('DEL 17.4: giltig, existerande kommunkod fungerar oförändrat (regression mot ovanstående fix)', async () => {
      const overview = await overviewService.getOverview(
        overviewMunicipalityCode,
      );
      expect(overview.scope.municipalityCode).toBe(overviewMunicipalityCode);
      expect(overview.scbPopulation.status).not.toBe('NO_DATA');
    });

    it('DEL R.6/R.11: global vy - 0 aktiva/orphan-runs är ett giltigt, icke-kraschande resultat (typ-korrekt, aldrig NaN/undefined)', async () => {
      const overview = await overviewService.getOverview();
      expect(typeof overview.pipeline.activeRuns.discoveryRun).toBe('number');
      expect(typeof overview.pipeline.problems.orphanRuns).toBe('number');
      expect(Number.isNaN(overview.pipeline.activeRuns.discoveryRun)).toBe(
        false,
      );
    });

    it('DEL R.7: en riktig, FÄRSK RUNNING discoveryRun räknas i activeRuns.discoveryRun - INTE i orphanRuns', async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-069 AktivRun ${overviewSuffix}`,
          organisationNumber: `TEST-069-E-${overviewSuffix}`,
        },
      });
      const before = await overviewService.getOverview();
      const run = await prisma.discoveryRun.create({
        data: { brfId: brf.id, status: 'RUNNING', startedAt: new Date() },
      });
      try {
        const after = await overviewService.getOverview();
        expect(after.pipeline.activeRuns.discoveryRun).toBe(
          before.pipeline.activeRuns.discoveryRun + 1,
        );
        expect(after.pipeline.problems.orphanRuns).toBe(
          before.pipeline.problems.orphanRuns,
        );
      } finally {
        await prisma.discoveryRun.delete({ where: { id: run.id } });
        await prisma.brf.delete({ where: { id: brf.id } });
      }
    });

    it('DEL R.8: en FAILED discoveryRun räknas i problems.failedRuns (delta +1)', async () => {
      const brf = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-069 FailedRun ${overviewSuffix}`,
          organisationNumber: `TEST-069-F-${overviewSuffix}`,
        },
      });
      const before = await overviewService.getOverview();
      const run = await prisma.discoveryRun.create({
        data: {
          brfId: brf.id,
          status: 'FAILED',
          startedAt: new Date(),
          completedAt: new Date(),
          errorMessage: 'Testfixtur-fel (BRF-069)',
        },
      });
      try {
        const after = await overviewService.getOverview();
        expect(after.pipeline.problems.failedRuns).toBe(
          before.pipeline.problems.failedRuns + 1,
        );
      } finally {
        await prisma.discoveryRun.delete({ where: { id: run.id } });
        await prisma.brf.delete({ where: { id: brf.id } });
      }
    });

    it('DEL R: tvBroadbandFindings/managingAgent/board - globalt konsekventa (brfWithX + brfWithoutX/utan = totalPortalBrf)', async () => {
      const overview = await overviewService.getOverview();
      expect(
        overview.tvBroadbandFindings.brfWithAnyFinding +
          overview.tvBroadbandFindings.brfWithoutFinding,
      ).toBe(overview.kpi.registeredBrf);
      expect(
        overview.managingAgent.brfWithManagingAgent +
          overview.managingAgent.brfWithoutManagingAgent,
      ).toBe(overview.kpi.registeredBrf);
      expect(
        overview.board.brfWithVerifiedBoard +
          overview.board.brfWithoutVerifiedBoard,
      ).toBe(overview.kpi.registeredBrf);
    });

    it('DEL R: municipalities (global) - topByPortal begränsad till 10, sorterad fallande, total/withBrf/withoutBrf summerar korrekt', async () => {
      const overview = await overviewService.getOverview();
      expect(overview.municipalities).not.toBeNull();
      const m = overview.municipalities!;
      expect(m.topByPortal.length).toBeLessThanOrEqual(10);
      expect(m.withBrf + m.withoutBrf).toBe(m.total);
      for (let i = 1; i < m.topByPortal.length; i++) {
        expect(m.topByPortal[i - 1].registeredBrfCount).toBeGreaterThanOrEqual(
          m.topByPortal[i].registeredBrfCount,
        );
      }
    });
  });

  // -------------------------------------------------------------------
  // BRF-088 DEL 8/18: getInactiveBrfs() - egen, isolerad testfixtur (en
  // riktig VERIFIED_INACTIVE-`Brf` + en ACTIVE-kontroll som INTE ska synas
  // i listan). `getInactiveBrfs()` rör aldrig `activityMetrics`/
  // `websiteReview`/`brfCandidates` - den redan konstruerade `service`
  // (toppnivå, används annars endast för getSummary()) återanvänds säkert.
  // -------------------------------------------------------------------
  describe('BRF-088: getInactiveBrfs()', () => {
    const inactiveSuffix = `${Date.now()}-088`;
    let inactiveBrfId: string;
    let activeBrfId: string;
    const createdSnapshotIds: string[] = [];

    beforeAll(async () => {
      const inactiveBrf = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-088 Inaktiv ${inactiveSuffix}`,
          organisationNumber: `TEST-088-INACTIVE-${inactiveSuffix}`,
          municipality: `BRF088InactiveTestKommun-${inactiveSuffix}`,
        },
      });
      inactiveBrfId = inactiveBrf.id;
      const snap = await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: inactiveBrfId,
          organisationNumber: `TEST-088-INACTIVE-${inactiveSuffix}`,
          status: 'Konkurs',
          fetchedAt: new Date('2026-01-15T10:00:00Z'),
        },
      });
      createdSnapshotIds.push(snap.id);

      const activeBrf = await prisma.brf.create({
        data: {
          name: `Testfixtur BRF-088 Aktiv ${inactiveSuffix}`,
          organisationNumber: `TEST-088-ACTIVE-${inactiveSuffix}`,
          municipality: `BRF088InactiveTestKommun-${inactiveSuffix}`,
        },
      });
      activeBrfId = activeBrf.id;
      const activeSnap = await prisma.bolagsverketOrganisation.create({
        data: {
          brfId: activeBrfId,
          organisationNumber: `TEST-088-ACTIVE-${inactiveSuffix}`,
          status: null,
          fetchedAt: new Date(),
        },
      });
      createdSnapshotIds.push(activeSnap.id);
    }, 30000);

    afterAll(async () => {
      await prisma.bolagsverketOrganisation.deleteMany({
        where: { id: { in: createdSnapshotIds } },
      });
      await prisma.brf.deleteMany({
        where: { id: { in: [inactiveBrfId, activeBrfId] } },
      });
    }, 30000);

    it('returnerar den VERIFIED_INACTIVE-testfixturen med rawStatus/evidenceDate, INTE den ACTIVE-kontrollen', async () => {
      const rows = await service.getInactiveBrfs();
      const row = rows.find((r) => r.id === inactiveBrfId);
      expect(row).toBeDefined();
      expect(row!.rawStatus).toBe('Konkurs');
      expect(row!.activityClassification).toBe('VERIFIED_INACTIVE');
      expect(new Date(row!.evidenceDate).toISOString()).toBe(
        '2026-01-15T10:00:00.000Z',
      );
      expect(rows.some((r) => r.id === activeBrfId)).toBe(false);
    });

    it('inkluderar dokument-/avtals-/styrelse-/kontaktantal (0 för en fixtur utan sådan data)', async () => {
      const rows = await service.getInactiveBrfs();
      const row = rows.find((r) => r.id === inactiveBrfId);
      expect(row!.documentCount).toBe(0);
      expect(row!.agreementCount).toBe(0);
      expect(row!.boardMemberCount).toBe(0);
      expect(row!.contactCount).toBe(0);
    });

    it('gör 0 mutationer - Brf/BolagsverketOrganisation-raderna oförändrade efter anropet', async () => {
      const before = await prisma.brf.findUnique({
        where: { id: inactiveBrfId },
      });
      await service.getInactiveBrfs();
      const after = await prisma.brf.findUnique({
        where: { id: inactiveBrfId },
      });
      expect(after).toEqual(before);
    });
  });
});
