import {
  ANNUAL_REPORT_IMPORT_WINDOW_YEARS,
  buildTooOldReason,
  evaluateAnnualReportImportAge,
  getMinimumAnnualReportImportFiscalYear,
  TOO_OLD_REASON_PREFIX,
} from './annual-report-import-policy';

describe('annual-report-import-policy (BRF-097)', () => {
  describe('getMinimumAnnualReportImportFiscalYear - DEL 4 dynamisk gräns', () => {
    it('2026 -> 2020', () => {
      expect(getMinimumAnnualReportImportFiscalYear(2026)).toBe(2020);
    });
    it('2027 -> 2021 (rollover)', () => {
      expect(getMinimumAnnualReportImportFiscalYear(2027)).toBe(2021);
    });
    it('2028 -> 2022 (rollover)', () => {
      expect(getMinimumAnnualReportImportFiscalYear(2028)).toBe(2022);
    });
    it('är alltid currentYear - ANNUAL_REPORT_IMPORT_WINDOW_YEARS, aldrig hårdkodad', () => {
      for (const year of [2026, 2027, 2028, 2031, 2050]) {
        expect(getMinimumAnnualReportImportFiscalYear(year)).toBe(
          year - ANNUAL_REPORT_IMPORT_WINDOW_YEARS,
        );
      }
    });
  });

  describe('evaluateAnnualReportImportAge - DEL 27 boundary-tester', () => {
    it('currentYear 2026, fiscalYear 2026 -> ELIGIBLE', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2026, currentYear: 2026 }),
      ).toBe('ELIGIBLE');
    });
    it('currentYear 2026, fiscalYear 2025 -> ELIGIBLE', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2025, currentYear: 2026 }),
      ).toBe('ELIGIBLE');
    });
    it('currentYear 2026, fiscalYear 2020 -> ELIGIBLE (gränsåret inkluderat)', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2020, currentYear: 2026 }),
      ).toBe('ELIGIBLE');
    });
    it('currentYear 2026, fiscalYear 2019 -> TOO_OLD', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2019, currentYear: 2026 }),
      ).toBe('TOO_OLD');
    });
    it('currentYear 2026, fiscalYear 2018 -> TOO_OLD', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2018, currentYear: 2026 }),
      ).toBe('TOO_OLD');
    });
    it('fiscalYear undefined -> UNKNOWN_YEAR (aldrig TOO_OLD)', () => {
      expect(
        evaluateAnnualReportImportAge({
          fiscalYear: undefined,
          currentYear: 2026,
        }),
      ).toBe('UNKNOWN_YEAR');
    });
    it('fiscalYear null -> UNKNOWN_YEAR (aldrig TOO_OLD)', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: null, currentYear: 2026 }),
      ).toBe('UNKNOWN_YEAR');
    });

    it('currentYear 2027, fiscalYear 2021 -> ELIGIBLE (rollover)', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2021, currentYear: 2027 }),
      ).toBe('ELIGIBLE');
    });
    it('currentYear 2027, fiscalYear 2020 -> TOO_OLD (rollover)', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2020, currentYear: 2027 }),
      ).toBe('TOO_OLD');
    });

    it('currentYear 2028, fiscalYear 2022 -> ELIGIBLE (rollover)', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2022, currentYear: 2028 }),
      ).toBe('ELIGIBLE');
    });
    it('currentYear 2028, fiscalYear 2021 -> TOO_OLD (rollover)', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2021, currentYear: 2028 }),
      ).toBe('TOO_OLD');
    });

    it('ett fiscalYear i framtiden (t.ex. felaktigt tolkat) är fortfarande ELIGIBLE - denna policy blockerar bara GAMLA år, inget ansvar för framtidsvalidering', () => {
      expect(
        evaluateAnnualReportImportAge({ fiscalYear: 2099, currentYear: 2026 }),
      ).toBe('ELIGIBLE');
    });
  });

  describe('buildTooOldReason - läsbar, stabil policy-reason', () => {
    it('innehåller den greppbara TOO_OLD_REASON_PREFIX-markören', () => {
      const reason = buildTooOldReason({ fiscalYear: 2018, currentYear: 2026 });
      expect(reason.startsWith(TOO_OLD_REASON_PREFIX)).toBe(true);
    });
    it('nämner både det faktiska räkenskapsåret och gränsåret', () => {
      const reason = buildTooOldReason({ fiscalYear: 2018, currentYear: 2026 });
      expect(reason).toContain('2018');
      expect(reason).toContain('2020');
    });
  });
});
