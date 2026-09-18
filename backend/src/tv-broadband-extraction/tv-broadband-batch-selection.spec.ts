import { selectAnnualReportForMainBatch } from './tv-broadband-batch-selection';

describe('selectAnnualReportForMainBatch', () => {
  it('väljer 2025 före 2024 (DEL 34 #2)', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: 2024 },
      { documentId: 'b', fiscalYear: 2025 },
    ]);
    expect(result).toEqual({ documentId: 'b', fiscalYear: 2025 });
  });

  it('väljer 2024 före 2023 (DEL 34 #3)', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: 2023 },
      { documentId: 'b', fiscalYear: 2024 },
    ]);
    expect(result).toEqual({ documentId: 'b', fiscalYear: 2024 });
  });

  it('väljer 2025 även när 2023/2024 också finns', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: 2023 },
      { documentId: 'b', fiscalYear: 2024 },
      { documentId: 'c', fiscalYear: 2025 },
    ]);
    expect(result?.documentId).toBe('c');
  });

  it('exkluderar dokument äldre än 2023 från huvudbatchen (DEL 34 #4)', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: 2020 },
      { documentId: 'b', fiscalYear: 2014 },
    ]);
    expect(result).toBeNull();
  });

  it('faller INTE tillbaka till ett äldre år om 2023-2025 saknas', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: 2019 },
    ]);
    expect(result).toBeNull();
  });

  it('ignorerar dokument utan fastställt årtal (UNKNOWN)', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: null },
      { documentId: 'b', fiscalYear: 2024 },
    ]);
    expect(result?.documentId).toBe('b');
  });

  it('returnerar null för en tom lista', () => {
    expect(selectAnnualReportForMainBatch([])).toBeNull();
  });

  it('returnerar null om samtliga dokument saknar årtal', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'a', fiscalYear: null },
    ]);
    expect(result).toBeNull();
  });

  it('är deterministisk vid lika årtal (lägsta documentId vinner)', () => {
    const result = selectAnnualReportForMainBatch([
      { documentId: 'z-doc', fiscalYear: 2025 },
      { documentId: 'a-doc', fiscalYear: 2025 },
    ]);
    expect(result?.documentId).toBe('a-doc');
  });
});
