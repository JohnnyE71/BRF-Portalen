import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BoardCoverageService } from './board-coverage.service';

/**
 * BRF-040A DEL 13: integrationstest mot dev-databasen - verifierar att
 * frågelagret (documentId=null-filtreringen, kommun-skopningen) faktiskt
 * fungerar mot en riktig Prisma-klient, inte bara den rena beräkningen
 * (se board-coverage.spec.ts för den). Egen, unikt namngiven testkommun
 * (`Testkommun-boardcoverage-<timestamp>`) så fixturen aldrig blandas ihop
 * med riktiga kommuners data.
 */
describe('BoardCoverageService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BoardCoverageService;
  const municipality = `Testkommun-boardcoverage-${Date.now()}`;
  const brfIds: string[] = [];
  const sourceIds: string[] = [];

  async function createSourceReference() {
    const source = await prisma.source.create({
      data: {
        type: 'MANUAL_ENTRY',
        capturedAt: new Date(),
        reliability: 'HIGH',
      },
    });
    sourceIds.push(source.id);
    const sourceReference = await prisma.sourceReference.create({
      data: { sourceId: source.id, excerpt: 'BRF-040A testfixtur' },
    });
    return sourceReference.id;
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BoardCoverageService(prisma);

    const sourceReferenceId = await createSourceReference();

    const brfWithChairAndEmail = await prisma.brf.create({
      data: { name: `Brf Ordf ${Date.now()}`, municipality },
    });
    const brfWithHistoricalOnly = await prisma.brf.create({
      data: { name: `Brf Historisk ${Date.now()}`, municipality },
    });
    const brfWithNoBoard = await prisma.brf.create({
      data: { name: `Brf Utan styrelse ${Date.now()}`, municipality },
    });
    brfIds.push(
      brfWithChairAndEmail.id,
      brfWithHistoricalOnly.id,
      brfWithNoBoard.id,
    );

    // Aktuell (documentId=null) ordförande MED e-post - ska räknas.
    await prisma.boardMember.create({
      data: {
        brfId: brfWithChairAndEmail.id,
        name: 'Anna Ordförande',
        role: 'ORDFORANDE',
        email: 'anna@testfixtur.se',
        phone: null,
        dataQuality: 'INFERRED',
        sourceReferenceId,
      },
    });

    // HISTORISK styrelsemedlem (documentId satt) - ska ALDRIG räknas som
    // "aktuell" trots att den har en e-post.
    const historicalDoc = await prisma.document.create({
      data: {
        brfId: brfWithHistoricalOnly.id,
        documentType: 'ANNUAL_REPORT',
        title: 'Testårsredovisning',
        originalFileName: 'test.pdf',
        storagePath: `test/brf040a-${Date.now()}.pdf`,
        fileHash: `hash-brf040a-${Date.now()}`,
        fileSizeBytes: 100,
        mimeType: 'application/pdf',
        status: 'TEXT_EXTRACTED',
      },
    });
    await prisma.boardMember.create({
      data: {
        brfId: brfWithHistoricalOnly.id,
        documentId: historicalDoc.id,
        reportingYear: 2020,
        name: 'Historisk Person',
        role: 'ORDFORANDE',
        email: 'historisk@testfixtur.se',
        dataQuality: 'INFERRED',
        sourceReferenceId,
      },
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

  it('getMunicipalitySummaries: räknar endast AKTUELL (documentId=null) styrelse, inte historisk', async () => {
    const summaries = await service.getMunicipalitySummaries();
    const row = summaries.find((s) => s.municipality === municipality);
    expect(row).toBeDefined();
    expect(row!.brfTotal).toBe(3);
    expect(row!.brfWithBoardMember).toBe(1);
    expect(row!.brfWithChairperson).toBe(1);
    expect(row!.brfWithEmail).toBe(1);
    // Den historiska e-posten (historisk@testfixtur.se) ska INTE räknas.
    expect(row!.uniqueEmailCount).toBe(1);
  });

  it('getBrfDrillDown: filter=hasChairperson returnerar EXAKT rätt BRF, kommun-skopat', async () => {
    const rows = await service.getBrfDrillDown(municipality, 'hasChairperson');
    expect(rows).toHaveLength(1);
    expect(rows[0].chairpersonName).toBe('Anna Ordförande');
    expect(rows[0].hasEmail).toBe(true);
  });

  it('getBrfDrillDown: filter=missingBoardMember returnerar de två övriga', async () => {
    const rows = await service.getBrfDrillDown(
      municipality,
      'missingBoardMember',
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.hasEmail)).toEqual([false, false]);
  });
});
