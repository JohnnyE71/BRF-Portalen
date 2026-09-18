import {
  classifyAnnualReportCurrency,
  pickLatestAnnualReportYear,
  summarizeAnnualReportCurrency,
  CURRENT_PRIORITY_YEAR,
} from './annual-report-currency';

/**
 * BRF-024F DEL 3/4/24: den delade aktualitetsregeln för årsredovisningar
 * - 2025=CURRENT_PRIORITY, 2024/2023=RECENT, äldre=HISTORICAL,
 * null=UNKNOWN (gissas ALDRIG).
 */
describe('classifyAnnualReportCurrency (BRF-024F DEL 3/24)', () => {
  it('DEL 24.12: 2025 -> CURRENT_PRIORITY', () => {
    expect(classifyAnnualReportCurrency(2025)).toBe('CURRENT_PRIORITY');
    expect(CURRENT_PRIORITY_YEAR).toBe(2025);
  });

  it('2024 och 2023 -> RECENT', () => {
    expect(classifyAnnualReportCurrency(2024)).toBe('RECENT');
    expect(classifyAnnualReportCurrency(2023)).toBe('RECENT');
  });

  it('DEL 24.4/11: 2022 och äldre -> HISTORICAL', () => {
    expect(classifyAnnualReportCurrency(2022)).toBe('HISTORICAL');
    expect(classifyAnnualReportCurrency(2020)).toBe('HISTORICAL');
    expect(classifyAnnualReportCurrency(2014)).toBe('HISTORICAL');
  });

  it('DEL 24.5: null/undefined -> UNKNOWN, ALDRIG gissat till varken aktuellt eller historiskt', () => {
    expect(classifyAnnualReportCurrency(null)).toBe('UNKNOWN');
    expect(classifyAnnualReportCurrency(undefined)).toBe('UNKNOWN');
  });

  it('DEL 24.1-3: rankingordning 2025 > 2024 > 2023 > 2022 (mätt via klassificeringens allvarlighetsordning)', () => {
    const order: Record<string, number> = {
      CURRENT_PRIORITY: 0,
      RECENT: 1,
      HISTORICAL: 2,
      UNKNOWN: 3,
    };
    const rank2025 = order[classifyAnnualReportCurrency(2025)];
    const rank2024 = order[classifyAnnualReportCurrency(2024)];
    const rank2023 = order[classifyAnnualReportCurrency(2023)];
    const rank2022 = order[classifyAnnualReportCurrency(2022)];
    expect(rank2025).toBeLessThan(rank2024);
    expect(rank2024).toBe(rank2023); // båda RECENT, ingen inbördes ordning krävs av DEL 3
    expect(rank2023).toBeLessThan(rank2022);
  });

  it('stödjer ett injicerat currentPriorityYear för framtida sprintar (DEL 21-notering)', () => {
    expect(classifyAnnualReportCurrency(2026, 2026)).toBe('CURRENT_PRIORITY');
    expect(classifyAnnualReportCurrency(2025, 2026)).toBe('RECENT');
    expect(classifyAnnualReportCurrency(2023, 2026)).toBe('HISTORICAL');
  });
});

describe('pickLatestAnnualReportYear', () => {
  it('väljer det högsta kända årtalet, ignorerar null', () => {
    expect(pickLatestAnnualReportYear([2019, null, 2023, 2021])).toBe(2023);
  });

  it('returnerar null om listan är tom eller endast innehåller null', () => {
    expect(pickLatestAnnualReportYear([])).toBeNull();
    expect(pickLatestAnnualReportYear([null, null])).toBeNull();
  });
});

describe('summarizeAnnualReportCurrency (BRF-024F DEL 16/17)', () => {
  it('DEL 24.12: en BRF med en 2025-årsredovisning -> CURRENT_PRIORITY, hasDocumentWithUnknownYear=false', () => {
    const summary = summarizeAnnualReportCurrency([{ fiscalYear: 2025 }]);
    expect(summary.latestKnownYear).toBe(2025);
    expect(summary.currency).toBe('CURRENT_PRIORITY');
    expect(summary.hasDocumentWithUnknownYear).toBe(false);
  });

  it('flera dokument: senaste KÄNDA året väljs, en okänd årtalsrad flaggas separat men gissas aldrig till "senaste"', () => {
    const summary = summarizeAnnualReportCurrency([
      { fiscalYear: 2014 },
      { fiscalYear: null },
      { fiscalYear: 2022 },
    ]);
    expect(summary.latestKnownYear).toBe(2022);
    expect(summary.currency).toBe('HISTORICAL');
    expect(summary.hasDocumentWithUnknownYear).toBe(true);
  });

  it('DEL 24.11: endast ett historiskt dokument (2014) -> HISTORICAL, INTE aktuellt', () => {
    const summary = summarizeAnnualReportCurrency([{ fiscalYear: 2014 }]);
    expect(summary.currency).toBe('HISTORICAL');
  });

  it('inga dokument alls -> latestKnownYear=null, currency=UNKNOWN', () => {
    const summary = summarizeAnnualReportCurrency([]);
    expect(summary.latestKnownYear).toBeNull();
    expect(summary.currency).toBe('UNKNOWN');
    expect(summary.hasDocumentWithUnknownYear).toBe(false);
  });
});
