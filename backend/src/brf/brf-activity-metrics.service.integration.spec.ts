import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfActivityMetricsService } from './brf-activity-metrics.service';

/**
 * BRF-088 DEL 18: integrationstester mot dev-databasen för den nya
 * `BrfActivityMetricsService` - global metrics, per-kommun metrics,
 * ACTIVE/INACTIVE/UNKNOWN-aggregering, 100 %/partiell verifieringstäckning.
 * Egen, unik testkommun ("BRF088TestKommun") så testerna aldrig påverkar
 * de riktiga kommunernas siffror.
 */

function uniqueOrgNumber(seed: number): string {
  return String(7_870_000_000 + (seed % 1_000_000_000)).padStart(10, '0');
}

describe('BrfActivityMetricsService (BRF-088, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfActivityMetricsService;
  const createdBrfIds: string[] = [];
  const createdSnapshotIds: string[] = [];
  const TEST_MUNICIPALITY_A = 'BRF088TestKommunA';
  const TEST_MUNICIPALITY_B = 'BRF088TestKommunB';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new BrfActivityMetricsService(prisma);
  }, 30000);

  afterAll(async () => {
    const snapshotIds = createdSnapshotIds.filter(
      (id): id is string => id !== undefined,
    );
    if (snapshotIds.length > 0) {
      await prisma.bolagsverketOrganisation.deleteMany({
        where: { id: { in: snapshotIds } },
      });
    }
    const brfIds = createdBrfIds.filter((id): id is string => id !== undefined);
    if (brfIds.length > 0) {
      await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
    }
    await prisma.$disconnect();
  }, 30000);

  async function createBrf(seed: number, municipality: string) {
    const brf = await prisma.brf.create({
      data: {
        organisationNumber: uniqueOrgNumber(seed),
        name: `Brf BRF-088 Testförening ${seed}`,
        municipality,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  async function createSnapshot(
    brfId: string,
    seed: number,
    status: string | null,
  ) {
    const snap = await prisma.bolagsverketOrganisation.create({
      data: {
        brfId,
        organisationNumber: uniqueOrgNumber(seed),
        status,
        fetchedAt: new Date(),
      },
    });
    createdSnapshotIds.push(snap.id);
    return snap;
  }

  it('getMetricsForMunicipality: 1 ACTIVE + 1 INACTIVE + 1 UNKNOWN -> korrekt aggregering, total=summan, coverage=2/3', async () => {
    const active = await createBrf(101, TEST_MUNICIPALITY_A);
    await createSnapshot(active.id, 101, null);
    const inactive = await createBrf(102, TEST_MUNICIPALITY_A);
    await createSnapshot(inactive.id, 102, 'Konkurs');
    await createBrf(103, TEST_MUNICIPALITY_A); // UNKNOWN - ingen snapshot.

    const metrics =
      await service.getMetricsForMunicipality(TEST_MUNICIPALITY_A);

    expect(metrics.totalRecords).toBe(3);
    expect(metrics.verifiedActive).toBe(1);
    expect(metrics.verifiedInactive).toBe(1);
    expect(metrics.unknownActivity).toBe(1);
    expect(
      metrics.verifiedActive +
        metrics.verifiedInactive +
        metrics.unknownActivity,
    ).toBe(metrics.totalRecords);
    expect(metrics.verificationCoveragePercent).toBeCloseTo((2 / 3) * 100, 1);
  });

  it('getMetricsForMunicipality: samtliga ACTIVE -> 100 % verification coverage', async () => {
    const a = await createBrf(111, TEST_MUNICIPALITY_B);
    await createSnapshot(a.id, 111, null);
    const b = await createBrf(112, TEST_MUNICIPALITY_B);
    await createSnapshot(b.id, 112, null);

    const metrics =
      await service.getMetricsForMunicipality(TEST_MUNICIPALITY_B);

    expect(metrics.unknownActivity).toBe(0);
    expect(metrics.verificationCoveragePercent).toBe(100);
  });

  it('getGlobalMetrics: inkluderar HELA populationen, total >= testkommunernas rader', async () => {
    const globalMetrics = await service.getGlobalMetrics();
    const scopedA =
      await service.getMetricsForMunicipality(TEST_MUNICIPALITY_A);
    expect(globalMetrics.totalRecords).toBeGreaterThanOrEqual(
      scopedA.totalRecords,
    );
    expect(
      globalMetrics.verifiedActive +
        globalMetrics.verifiedInactive +
        globalMetrics.unknownActivity,
    ).toBe(globalMetrics.totalRecords);
  });

  it('getMunicipalityMetrics: innehåller en rad per testkommun med korrekt aggregering', async () => {
    const rows = await service.getMunicipalityMetrics();
    const rowA = rows.find((r) => r.municipality === TEST_MUNICIPALITY_A);
    const rowB = rows.find((r) => r.municipality === TEST_MUNICIPALITY_B);
    expect(rowA).toBeDefined();
    expect(rowB).toBeDefined();
    expect(rowA!.totalRecords).toBe(3);
    expect(rowB!.totalRecords).toBe(2);
    expect(rowB!.verificationCoveragePercent).toBe(100);
  });

  it('en kommun utan någon Brf returneras aldrig (0-rader ingår inte)', async () => {
    const rows = await service.getMunicipalityMetrics();
    expect(rows.some((r) => r.municipality === 'BRF088-Kommun-Utan-Brf')).toBe(
      false,
    );
  });
});
