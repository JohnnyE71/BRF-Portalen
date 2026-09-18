import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { SearchUsageService } from './search-usage.service';
import { loadSearchCostConfig } from './search-cost-config';

/**
 * BRF-024E0 DEL 25: integrationstest mot dev-databasen - egna, tidsstämplade
 * testrader (provider="test-fixture-<ts>") som städas bort i afterAll. Rör
 * ALDRIG riktig SearchProviderUsage-data från andra providers.
 */
describe('SearchUsageService (BRF-024E0, integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: SearchUsageService;
  const costConfig = loadSearchCostConfig({
    SEARCH_COST_PER_1000_REQUESTS_SEK: '50',
  });
  const provider = `test-fixture-${Date.now()}`;
  const createdIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new SearchUsageService(prisma);
  }, 30000);

  afterAll(async () => {
    await prisma.searchProviderUsage
      .deleteMany({ where: { id: { in: createdIds } } })
      .catch(() => undefined);
    await prisma.$disconnect();
  }, 30000);

  it('recordRun() skriver ingen rad om requestCount är 0', async () => {
    await service.recordRun(
      {
        provider,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        municipalityCode: null,
        municipalityName: null,
        brfCount: 5,
      },
      costConfig,
    );
    const rows = await prisma.searchProviderUsage.findMany({
      where: { provider },
    });
    expect(rows).toHaveLength(0);
  });

  it('recordRun() beräknar estimatedCostSek = requestCount × costPerRequestSek och sparar ögonblicksbilden', async () => {
    await service.recordRun(
      {
        provider,
        requestCount: 468,
        successCount: 460,
        failureCount: 8,
        municipalityCode: '1401',
        municipalityName: 'Mölndal',
        brfCount: 156,
      },
      costConfig,
    );
    const rows = await prisma.searchProviderUsage.findMany({
      where: { provider },
    });
    createdIds.push(...rows.map((r) => r.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].requestCount).toBe(468);
    expect(rows[0].estimatedCostSek).toBe(23.4);
    expect(rows[0].costPer1000RequestsSekAtRunTime).toBe(50);
    expect(rows[0].municipalityCode).toBe('1401');
  });

  it('getByMunicipality() aggregerar per kommun och exkluderar null-kommun', async () => {
    await service.recordRun(
      {
        provider,
        requestCount: 120,
        successCount: 120,
        failureCount: 0,
        municipalityCode: '1402',
        municipalityName: 'Partille',
        brfCount: 65,
      },
      costConfig,
    );
    await service.recordRun(
      {
        provider,
        requestCount: 30,
        successCount: 30,
        failureCount: 0,
        municipalityCode: null,
        municipalityName: null,
        brfCount: 3,
      },
      costConfig,
    );
    const rows = await prisma.searchProviderUsage.findMany({
      where: { provider },
    });
    createdIds.push(
      ...rows.map((r) => r.id).filter((id) => !createdIds.includes(id)),
    );

    const breakdown = await service.getByMunicipality();
    const molndal = breakdown.find((b) => b.municipalityCode === '1401');
    const partille = breakdown.find((b) => b.municipalityCode === '1402');
    expect(molndal?.requestCount).toBeGreaterThanOrEqual(468);
    expect(partille?.requestCount).toBeGreaterThanOrEqual(120);
    expect(partille?.estimatedCostSek).toBeGreaterThanOrEqual(6);
  });

  it('getByProvider() aggregerar per provider (provider-agnostisk modell)', async () => {
    const breakdown = await service.getByProvider();
    const row = breakdown.find((b) => b.provider === provider);
    expect(row).toBeDefined();
    expect(row!.requestCount).toBeGreaterThanOrEqual(618);
  });

  it('BRF-024E1 DEL 19: recordRun() med intent lagras och kan aggregeras separat via getByIntent()', async () => {
    await service.recordRun(
      {
        provider,
        requestCount: 5,
        successCount: 5,
        failureCount: 0,
        municipalityCode: null,
        municipalityName: null,
        brfCount: 5,
        intent: 'OFFICIAL_WEBSITE',
      },
      costConfig,
    );
    const rows = await prisma.searchProviderUsage.findMany({
      where: { provider, intent: 'OFFICIAL_WEBSITE' },
    });
    createdIds.push(
      ...rows.map((r) => r.id).filter((id) => !createdIds.includes(id)),
    );
    expect(rows).toHaveLength(1);

    const breakdown = await service.getByIntent();
    const row = breakdown.find((b) => b.intent === 'OFFICIAL_WEBSITE');
    expect(row).toBeDefined();
    expect(row!.requestCount).toBeGreaterThanOrEqual(5);
  });

  it('recordRun() utan intent lagrar null (bakåtkompatibelt med BRF-024E0-anropare)', async () => {
    await service.recordRun(
      {
        provider,
        requestCount: 2,
        successCount: 2,
        failureCount: 0,
        municipalityCode: null,
        municipalityName: null,
        brfCount: 2,
      },
      costConfig,
    );
    const rows = await prisma.searchProviderUsage.findMany({
      where: { provider, intent: null },
    });
    createdIds.push(
      ...rows.map((r) => r.id).filter((id) => !createdIds.includes(id)),
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  it('getMonthlySummary() räknar in denna körning i "denna månad" och "totalt"', async () => {
    const summary = await service.getMonthlySummary();
    expect(summary.thisMonth.requestCount).toBeGreaterThanOrEqual(618);
    expect(summary.total.requestCount).toBeGreaterThanOrEqual(618);
  });
});
