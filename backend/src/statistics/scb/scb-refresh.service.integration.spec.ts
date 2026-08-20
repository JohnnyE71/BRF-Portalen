import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { OfficialStatisticMetric } from '../../../generated/prisma/client';
import { ScbRefreshService } from './scb-refresh.service';
import { ScbApiError } from './scb-statistics.errors';
import type { ScbTableMetadata } from './scb-statistics-client';
import type { ScbStatisticsClient } from './scb-statistics-client';
import type { JsonStat2Dataset } from './scb-json-stat2';
import type { ScbMetricTableConfig, ScbMunicipality } from './scb-tables';

/**
 * BRF-020C DEL 21/23: integrationstest mot dev-databasen, men mot en
 * FIXTUR-konfiguration med PÅHITTADE tabell-id:n (`FAKE_TAB_*`) OCH en
 * påhittad kommunlista - INGET nätverksanrop mot riktiga SCB, och kan
 * därför ALDRIG skriva över de riktiga, live-verifierade TAB824/TAB822/
 * TAB628-snapshotraderna eller de riktiga kommunkoderna 1480/1481/1402
 * (se `ScbRefreshService`s injicerbara `metricTables`/`municipalities`-
 * parametrar). All testdata städas bort i `afterAll`.
 */

const FAKE_MUNICIPALITY_CODE = '9001';
const FAKE_MUNICIPALITIES: ScbMunicipality[] = [
  { code: FAKE_MUNICIPALITY_CODE, name: 'Testkommun' },
];
const FAKE_METRIC_A = OfficialStatisticMetric.POPULATION;
const FAKE_METRIC_B = OfficialStatisticMetric.DWELLINGS_BY_BUILDING_PERIOD;

const SIMPLE_CONFIG: ScbMetricTableConfig = {
  metric: FAKE_METRIC_A,
  tableId: 'FAKE_TAB_SIMPLE',
  contentsCode: 'X1',
  unit: 'test-enhet',
};

const BREAKDOWN_CONFIG: ScbMetricTableConfig = {
  metric: FAKE_METRIC_B,
  tableId: 'FAKE_TAB_BREAKDOWN',
  contentsCode: 'X2',
  unit: 'test-enhet',
  breakdownDimension: 'Kategori',
};

const FAILING_CONFIG: ScbMetricTableConfig = {
  metric: OfficialStatisticMetric.DWELLINGS_TOTAL,
  tableId: 'FAKE_TAB_FAILS',
  contentsCode: 'X3',
  unit: 'test-enhet',
};

function buildSimpleDataset(value: number): JsonStat2Dataset {
  return {
    version: '2.0',
    class: 'dataset',
    label: 'Fixtur',
    updated: '2026-01-01T00:00:00Z',
    note: ['Testnotering om metodbrott.'],
    id: ['Region', 'ContentsCode', 'Tid'],
    size: [1, 1, 1],
    dimension: {
      Region: {
        label: 'region',
        category: {
          index: { [FAKE_MUNICIPALITY_CODE]: 0 },
          label: { [FAKE_MUNICIPALITY_CODE]: 'Testkommun' },
        },
      },
      ContentsCode: {
        label: 'innehåll',
        category: { index: { X1: 0 }, label: { X1: 'Antal' } },
      },
      Tid: {
        label: 'tid',
        category: { index: { '2025': 0 }, label: { '2025': '2025' } },
      },
    },
    value: [value],
  };
}

function buildBreakdownDataset(): JsonStat2Dataset {
  return {
    version: '2.0',
    class: 'dataset',
    label: 'Fixtur med underkategori',
    updated: '2026-01-01T00:00:00Z',
    id: ['Region', 'Kategori', 'ContentsCode', 'Tid'],
    size: [1, 2, 1, 1],
    dimension: {
      Region: {
        label: 'region',
        category: {
          index: { [FAKE_MUNICIPALITY_CODE]: 0 },
          label: { [FAKE_MUNICIPALITY_CODE]: 'Testkommun' },
        },
      },
      Kategori: {
        label: 'kategori',
        category: {
          index: { A: 0, B: 1 },
          label: { A: 'Kategori A', B: 'Kategori B' },
        },
      },
      ContentsCode: {
        label: 'innehåll',
        category: { index: { X2: 0 }, label: { X2: 'Antal' } },
      },
      Tid: {
        label: 'tid',
        category: { index: { '2025': 0 }, label: { '2025': '2025' } },
      },
    },
    value: [10, 20],
  };
}

class FakeScbStatisticsClient {
  callLog: string[] = [];
  simpleValue = 100;

  getTableMetadata(tableId: string): Promise<ScbTableMetadata> {
    this.callLog.push(`metadata:${tableId}`);
    if (tableId === FAILING_CONFIG.tableId) {
      return Promise.reject(
        new ScbApiError('SERVER_ERROR', 'Simulerat SCB-fel.', 500),
      );
    }
    return Promise.resolve(buildSimpleDataset(0));
  }

  getTableData(tableId: string): Promise<JsonStat2Dataset> {
    this.callLog.push(`data:${tableId}`);
    if (tableId === SIMPLE_CONFIG.tableId)
      return Promise.resolve(buildSimpleDataset(this.simpleValue));
    if (tableId === BREAKDOWN_CONFIG.tableId)
      return Promise.resolve(buildBreakdownDataset());
    return Promise.reject(new Error(`Oväntat tableId i test: ${tableId}`));
  }
}

describe('ScbRefreshService (integrationstest, fixtur-konfiguration, inget nätverk)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.officialStatisticSnapshot.deleteMany({
      where: {
        sourceTable: {
          in: [
            SIMPLE_CONFIG.tableId,
            BREAKDOWN_CONFIG.tableId,
            FAILING_CONFIG.tableId,
          ],
        },
      },
    });
    await prisma.$disconnect();
  });

  it('hämtar och upserterar snapshots idempotent (andra körningen: 0 nya, allt oförändrat)', async () => {
    const fakeClient = new FakeScbStatisticsClient();
    const service = new ScbRefreshService(
      prisma,
      fakeClient as unknown as ScbStatisticsClient,
      [SIMPLE_CONFIG],
      FAKE_MUNICIPALITIES,
    );

    const first = await service.refresh();
    expect(first.inserted).toBe(1);
    expect(first.updated).toBe(0);
    expect(first.unchanged).toBe(0);
    expect(first.metrics[0]).toEqual({
      metric: FAKE_METRIC_A,
      tableId: SIMPLE_CONFIG.tableId,
      dataPoints: 1,
    });

    const second = await service.refresh();
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.unchanged).toBe(1);

    const row = await prisma.officialStatisticSnapshot.findFirst({
      where: { sourceTable: SIMPLE_CONFIG.tableId },
    });
    expect(row).not.toBeNull();
    expect(Number(row!.value)).toBe(100);
    expect(row!.geographyCode).toBe(FAKE_MUNICIPALITY_CODE);
    expect(row!.breakdown).toBe(''); // §DEL 3: ALDRIG null, tom sträng för mått utan underkategori.
    // §DEL 22: SCB:s metodnotering bevarad som metadata.
    expect((row!.dimensions as { scbNote?: string[] })?.scbNote).toEqual([
      'Testnotering om metodbrott.',
    ]);
  });

  it('en ändrad källvärde ger UPDATED vid nästa körning, inte en dubblett', async () => {
    const fakeClient = new FakeScbStatisticsClient();
    const service = new ScbRefreshService(
      prisma,
      fakeClient as unknown as ScbStatisticsClient,
      [SIMPLE_CONFIG],
      FAKE_MUNICIPALITIES,
    );
    await service.refresh();

    fakeClient.simpleValue = 250;
    const result = await service.refresh();
    expect(result.inserted).toBe(0);
    expect(result.updated).toBe(1);
    expect(result.unchanged).toBe(0);

    const rows = await prisma.officialStatisticSnapshot.findMany({
      where: { sourceTable: SIMPLE_CONFIG.tableId },
    });
    expect(rows).toHaveLength(1); // fortfarande bara EN rad, ingen dubblett
    expect(Number(rows[0].value)).toBe(250);
  });

  it('DEL 6: en breakdown-dimension ger EN rad per underkategori', async () => {
    const fakeClient = new FakeScbStatisticsClient();
    const service = new ScbRefreshService(
      prisma,
      fakeClient as unknown as ScbStatisticsClient,
      [BREAKDOWN_CONFIG],
      FAKE_MUNICIPALITIES,
    );
    const result = await service.refresh();
    expect(result.inserted).toBe(2);

    const rows = await prisma.officialStatisticSnapshot.findMany({
      where: { sourceTable: BREAKDOWN_CONFIG.tableId },
      orderBy: { breakdown: 'asc' },
    });
    expect(
      rows.map((r) => ({ breakdown: r.breakdown, value: Number(r.value) })),
    ).toEqual([
      { breakdown: 'A', value: 10 },
      { breakdown: 'B', value: 20 },
    ]);
  });

  it('DEL 21: en misslyckad metric rapporteras med fel men hindrar INTE andra metrics, och raderar/nollställer ALDRIG befintlig data för den misslyckade metricen', async () => {
    const fakeClient = new FakeScbStatisticsClient();
    const service = new ScbRefreshService(
      prisma,
      fakeClient as unknown as ScbStatisticsClient,
      [SIMPLE_CONFIG, FAILING_CONFIG],
      FAKE_MUNICIPALITIES,
    );

    const result = await service.refresh();
    const simpleResult = result.metrics.find(
      (m) => m.tableId === SIMPLE_CONFIG.tableId,
    );
    const failingResult = result.metrics.find(
      (m) => m.tableId === FAILING_CONFIG.tableId,
    );

    expect(simpleResult?.dataPoints).toBe(1); // den friska metricen gick igenom trots att den andra misslyckades.
    expect(failingResult?.error).toContain('SERVER_ERROR');
    expect(failingResult?.dataPoints).toBe(0);

    // Ingen rad alls skapad för den misslyckade metricen - inte en rad med null/0 heller.
    const failedRows = await prisma.officialStatisticSnapshot.findMany({
      where: { sourceTable: FAILING_CONFIG.tableId },
    });
    expect(failedRows).toHaveLength(0);
  });

  it('DEL 21 (stale-fallback): om en tidigare lyckad metric SEDAN misslyckas vid en ny körning finns den gamla, giltiga raden KVAR oförändrad', async () => {
    const fakeClient = new FakeScbStatisticsClient();
    const service = new ScbRefreshService(
      prisma,
      fakeClient as unknown as ScbStatisticsClient,
      [SIMPLE_CONFIG],
      FAKE_MUNICIPALITIES,
    );
    await service.refresh(); // lyckad körning, skapar en rad med value=100

    // Byt till en klient som alltid kastar för SAMMA tableId (simulerar ett SCB-avbrott).
    const brokenClient = {
      getTableMetadata: () =>
        Promise.reject(
          new ScbApiError('NETWORK_ERROR', 'Simulerat SCB-avbrott.'),
        ),
      getTableData: () =>
        Promise.reject(
          new ScbApiError('NETWORK_ERROR', 'Simulerat SCB-avbrott.'),
        ),
    };
    const brokenService = new ScbRefreshService(
      prisma,
      brokenClient as unknown as ScbStatisticsClient,
      [SIMPLE_CONFIG],
      FAKE_MUNICIPALITIES,
    );
    const result = await brokenService.refresh();
    expect(result.metrics[0].error).toContain('NETWORK_ERROR');

    // Den GAMLA, giltiga raden ska fortfarande finnas kvar OFÖRÄNDRAD.
    const row = await prisma.officialStatisticSnapshot.findFirst({
      where: { sourceTable: SIMPLE_CONFIG.tableId },
    });
    expect(row).not.toBeNull();
    expect(Number(row!.value)).toBe(100);
  });
});
