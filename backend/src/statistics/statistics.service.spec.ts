import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { OfficialStatisticMetric } from '../../generated/prisma/client';
import {
  StatisticsService,
  OfficialMetricPoint,
  computeTenureBrfShare,
} from './statistics.service';

function point(
  overrides: Partial<OfficialMetricPoint> = {},
): OfficialMetricPoint {
  return {
    metric: OfficialStatisticMetric.DWELLINGS_TOTAL,
    value: 1000,
    unit: 'lägenheter',
    period: '2025',
    breakdown: '',
    source: 'SCB',
    sourceTable: 'TAB824',
    sourceUpdatedAt: null,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('computeTenureBrfShare (ren funktion, BRF-020C DEL 5)', () => {
  it('beräknar andelen och märker resultatet som derived med en förklarande definition', () => {
    const result = computeTenureBrfShare(
      point({
        metric: OfficialStatisticMetric.DWELLINGS_TENURE_BRF,
        value: 300,
      }),
      point({ value: 1000 }),
    );
    expect(result).not.toBeNull();
    expect(result!.isDerived).toBe(true);
    expect(result!.value).toBeCloseTo(0.3);
    expect(result!.definition.length).toBeGreaterThan(0);
  });

  it('returnerar null om någon av mätpunkterna saknas - gissar aldrig', () => {
    expect(computeTenureBrfShare(null, point())).toBeNull();
    expect(computeTenureBrfShare(point(), null)).toBeNull();
  });

  it('returnerar null om de två mätpunkterna gäller OLIKA perioder - blandar aldrig år', () => {
    const numerator = point({ period: '2024', value: 300 });
    const denominator = point({ period: '2025', value: 1000 });
    expect(computeTenureBrfShare(numerator, denominator)).toBeNull();
  });

  it('returnerar null vid division med noll istället för att krascha/ge Infinity', () => {
    expect(
      computeTenureBrfShare(point({ value: 100 }), point({ value: 0 })),
    ).toBeNull();
  });
});

describe('StatisticsService (integrationstest mot dev-databasen, fiktiv geografikod)', () => {
  let prisma: PrismaService;
  let service: StatisticsService;
  const FAKE_CODE = '9099';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new StatisticsService(prisma);
    await prisma.officialStatisticSnapshot.create({
      data: {
        source: 'SCB',
        sourceTable: 'TEST_TIMESERIES_TAB',
        metric: OfficialStatisticMetric.POPULATION,
        geographyCode: FAKE_CODE,
        geographyName: 'Fiktiv testkommun',
        period: '2020',
        breakdown: '',
        value: 42,
        unit: 'personer',
        fetchedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.officialStatisticSnapshot.deleteMany({
      where: { sourceTable: 'TEST_TIMESERIES_TAB' },
    });
    await prisma.$disconnect();
  });

  it('getTimeSeries returnerar en tom, ofarlig lista (§DEL 20) för ett mått/geografi utan lagrad data - kraschar inte, gissar inte', async () => {
    const result = await service.getTimeSeries(
      OfficialStatisticMetric.DWELLINGS_TOTAL,
      '0000',
    );
    expect(result.points).toEqual([]);
    expect(result.unit).toBeNull();
  });

  it('getTimeSeries returnerar den lagrade punkten för en fiktiv geografikod', async () => {
    const result = await service.getTimeSeries(
      OfficialStatisticMetric.POPULATION,
      FAKE_CODE,
    );
    expect(result.points).toEqual([
      { period: '2020', breakdown: '', value: 42 },
    ]);
    expect(result.geographyName).toBe('Fiktiv testkommun');
  });

  it('getMunicipalityStatistics returnerar null för en okänd kommunkod istället för att gissa/krascha', async () => {
    const result = await service.getMunicipalityStatistics('finns-inte');
    expect(result).toBeNull();
  });
});
