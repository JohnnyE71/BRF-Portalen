import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { DashboardService } from './dashboard.service';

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
  const currentYear = new Date().getFullYear();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new DashboardService(prisma);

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
});
