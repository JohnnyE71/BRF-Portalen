import {
  CandidateAgeAuditInput,
  ExistingAnnualReportInput,
  summarizeCandidateAgeAudit,
  summarizeExistingAnnualReportAges,
} from './annual-report-import-audit-logic';

describe('annual-report-import-audit-logic (BRF-097)', () => {
  describe('summarizeExistingAnnualReportAges', () => {
    it('klassificerar ELIGIBLE/TOO_OLD/UNKNOWN korrekt och räknar totalt', () => {
      const documents: ExistingAnnualReportInput[] = [
        { fiscalYear: 2025 },
        { fiscalYear: 2020 },
        { fiscalYear: 2019 },
        { fiscalYear: 2010 },
        { fiscalYear: null },
        { fiscalYear: null },
      ];
      const summary = summarizeExistingAnnualReportAges(documents, 2026);
      expect(summary.totalAnnualReports).toBe(6);
      expect(summary.eligibleExisting).toBe(2); // 2025, 2020
      expect(summary.tooOldExisting).toBe(2); // 2019, 2010
      expect(summary.unknownYearExisting).toBe(2);
      expect(summary.minimumImportFiscalYear).toBe(2020);
    });

    it('yearDistribution räknar per FAKTISKT förekommande år, aldrig en hårdkodad lista', () => {
      const documents: ExistingAnnualReportInput[] = [
        { fiscalYear: 2020 },
        { fiscalYear: 2020 },
        { fiscalYear: 1998 },
        { fiscalYear: null },
      ];
      const summary = summarizeExistingAnnualReportAges(documents, 2026);
      expect(summary.yearDistribution['2020']).toBe(2);
      expect(summary.yearDistribution['1998']).toBe(1);
      expect(summary.yearDistribution['UNKNOWN']).toBe(1);
    });

    it('tom lista ger 0 överallt, ingen krasch', () => {
      const summary = summarizeExistingAnnualReportAges([], 2026);
      expect(summary.totalAnnualReports).toBe(0);
      expect(summary.eligibleExisting).toBe(0);
      expect(summary.tooOldExisting).toBe(0);
      expect(summary.unknownYearExisting).toBe(0);
    });
  });

  describe('summarizeCandidateAgeAudit', () => {
    it('klassificerar endast PENDING+ANNUAL_REPORT mot policyn, allt annat -> OTHER', () => {
      const candidates: CandidateAgeAuditInput[] = [
        {
          status: 'PENDING',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
        }, // ELIGIBLE
        {
          status: 'PENDING',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2010,
        }, // TOO_OLD
        {
          status: 'PENDING',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: null,
        }, // UNKNOWN_YEAR
        {
          status: 'IMPORTED',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2010,
        }, // OTHER (redan importerad)
        {
          status: 'PENDING',
          suggestedDocumentType: 'BYLAWS',
          suggestedFiscalYear: 2010,
        }, // OTHER (fel dokumenttyp)
      ];
      const summary = summarizeCandidateAgeAudit(candidates, 2026);
      expect(summary.totalCandidates).toBe(5);
      expect(summary.eligible).toBe(1);
      expect(summary.tooOld).toBe(1);
      expect(summary.unknownYear).toBe(1);
      expect(summary.other).toBe(2);
    });
  });
});
