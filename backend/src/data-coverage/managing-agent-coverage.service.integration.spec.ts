import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { ManagingAgentCoverageService } from './managing-agent-coverage.service';

/**
 * BRF-043 DEL 13/14/15: integrationstest mot dev-databasen - verifierar att
 * frågelagret (kommun-skopningen, den riktiga `ManagingAgent`/
 * `ExtractedFinding`-kopplingen) faktiskt fungerar mot en riktig Prisma-
 * klient, inte bara den rena beräkningen (se managing-agent-coverage.spec.ts
 * för den). Egen, unikt namngiven testkommun så fixturen aldrig blandas
 * ihop med riktiga kommuners data.
 */
describe('ManagingAgentCoverageService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: ManagingAgentCoverageService;
  const municipality = `Testkommun-managingagentcoverage-${Date.now()}`;
  const brfIds: string[] = [];
  const sourceIds: string[] = [];
  let hsbAgentId: string;

  let nextPageNumber = 1;

  async function createFinding(params: {
    brfId: string;
    documentId: string;
    normalizedName: string;
    managementType: string;
    verificationStatus: 'UNVERIFIED' | 'VERIFIED' | 'REJECTED';
    identifiedManagingAgentId?: string | null;
  }) {
    const pageNumber = nextPageNumber++;
    const source = await prisma.source.create({
      data: {
        type: 'DOCUMENT',
        documentId: params.documentId,
        capturedAt: new Date(),
        reliability: 'MEDIUM',
      },
    });
    sourceIds.push(source.id);
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id, pageNumber, excerpt: 'BRF-043 testfixtur' },
    });
    const documentText = await prisma.documentText.create({
      data: {
        documentId: params.documentId,
        pageNumber,
        rawText: 'testfixtur',
        extractionMethod: 'PDF_TEXT_LAYER',
      },
    });
    return prisma.extractedFinding.create({
      data: {
        documentTextId: documentText.id,
        brfId: params.brfId,
        findingType: 'MANAGEMENT_COMPANY_MENTION',
        proposedFields: {
          providerNameRaw: params.normalizedName,
          normalizedName: params.normalizedName,
          managementType: params.managementType,
          sourcePattern: 'AVTALET_MED',
        },
        managementCompanyName: params.normalizedName,
        verificationStatus: params.verificationStatus,
        identifiedManagingAgentId: params.identifiedManagingAgentId ?? null,
        sourceReferenceId: sourceReference.id,
      },
    });
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new ManagingAgentCoverageService(prisma);

    const hsb = await prisma.managingAgent.findUniqueOrThrow({
      where: { name: 'HSB' },
    });
    hsbAgentId = hsb.id;

    const brfApplied = await prisma.brf.create({
      data: {
        name: `Brf Applicerad ${Date.now()}`,
        municipality,
        managingAgentId: hsbAgentId,
      },
    });
    const brfPending = await prisma.brf.create({
      data: { name: `Brf Pending ${Date.now()}`, municipality },
    });
    const brfRejectedOnly = await prisma.brf.create({
      data: { name: `Brf Avvisad ${Date.now()}`, municipality },
    });
    const brfNothing = await prisma.brf.create({
      data: { name: `Brf Ingenting ${Date.now()}`, municipality },
    });
    brfIds.push(
      brfApplied.id,
      brfPending.id,
      brfRejectedOnly.id,
      brfNothing.id,
    );

    const document = await prisma.document.create({
      data: {
        brfId: brfPending.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning',
        originalFileName: 'test.pdf',
        storagePath: `test/brf043-${Date.now()}.pdf`,
        fileHash: `hash-brf043-${Date.now()}`,
        fileSizeBytes: 100,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });

    await createFinding({
      brfId: brfPending.id,
      documentId: document.id,
      normalizedName: 'Nabo',
      managementType: 'ECONOMIC',
      verificationStatus: 'UNVERIFIED',
    });
    await createFinding({
      brfId: brfRejectedOnly.id,
      documentId: document.id,
      normalizedName: 'Nabo',
      managementType: 'ECONOMIC',
      verificationStatus: 'REJECTED',
    });
  }, 30000);

  afterAll(async () => {
    for (const brfId of brfIds) {
      await prisma.brf.delete({ where: { id: brfId } }).catch(() => undefined);
    }
    for (const sourceId of sourceIds) {
      await prisma.source
        .delete({ where: { id: sourceId } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  }, 30000);

  it('getMunicipalitySummaries: applicerad/pending/avvisad/ingenting klassificeras korrekt mot riktig data', async () => {
    const summaries = await service.getMunicipalitySummaries();
    const row = summaries.find((s) => s.municipality === municipality);
    expect(row).toBeDefined();
    expect(row!.brfTotal).toBe(4);
    expect(row!.brfWithAppliedManagingAgent).toBe(1);
    expect(row!.brfWithAnyFinding).toBe(1);
    expect(row!.brfWithFindingNotYetApplied).toBe(1);
    // Avvisad + Ingenting = 2 st utan identifierad förvaltare.
    expect(row!.brfWithNoIdentifiedManagingAgent).toBe(2);
    expect(row!.appliedDistribution['HSB']).toBe(1);
  });

  it('getBrfDrillDown: filter=applied returnerar EXAKT rätt BRF med korrekt förvaltarnamn', async () => {
    const rows = await service.getBrfDrillDown(municipality, 'applied');
    expect(rows).toHaveLength(1);
    expect(rows[0].appliedAgentName).toBe('HSB');
  });

  it('getBrfDrillDown: filter=findingNotYetApplied returnerar EXAKT rätt BRF (den avvisade räknas INTE hit)', async () => {
    const rows = await service.getBrfDrillDown(
      municipality,
      'findingNotYetApplied',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].findings[0].normalizedName).toBe('Nabo');
    expect(rows[0].findings[0].verificationStatus).toBe('UNVERIFIED');
  });

  it('getBrfDrillDown: filter=noneIdentified returnerar de två övriga (avvisad + ingenting)', async () => {
    const rows = await service.getBrfDrillDown(municipality, 'noneIdentified');
    expect(rows).toHaveLength(2);
  });
});
