import {
  computeBrfDocumentCoverageRows,
  computeCoverageMatrix,
  computeLatestVerifiedAnnualReportYear,
  computeMunicipalityCoverageSummaries,
  isStaleAnnualReportYear,
  selectActiveSearchTargets,
  selectMissingTargets,
  STALE_ANNUAL_REPORT_MAX_AGE_YEARS,
} from './document-coverage';

describe('BRF-066 DEL F: computeLatestVerifiedAnnualReportYear', () => {
  it('returnerar det högsta fiscalYear bland ANNUAL_REPORT-dokument', () => {
    const year = computeLatestVerifiedAnnualReportYear([
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2015 },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2023 },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2019 },
    ]);
    expect(year).toBe(2023);
  });

  it('ignorerar andra dokumenttyper och dokument utan känt år', () => {
    const year = computeLatestVerifiedAnnualReportYear([
      { documentType: 'MANAGEMENT_REPORT', fiscalYear: 2025 },
      { documentType: 'ANNUAL_REPORT', fiscalYear: null },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2018 },
    ]);
    expect(year).toBe(2018);
  });

  it('returnerar null om ingen ANNUAL_REPORT med känt år finns', () => {
    expect(computeLatestVerifiedAnnualReportYear([])).toBeNull();
    expect(
      computeLatestVerifiedAnnualReportYear([
        { documentType: 'ANNUAL_REPORT', fiscalYear: null },
      ]),
    ).toBeNull();
  });

  it('äldre år tas aldrig bort/ignoreras - funktionen läser bara in, ändrar inget', () => {
    const documents = [
      { documentType: 'ANNUAL_REPORT' as const, fiscalYear: 2015 },
      { documentType: 'ANNUAL_REPORT' as const, fiscalYear: 2023 },
    ];
    computeLatestVerifiedAnnualReportYear(documents);
    expect(documents).toHaveLength(2);
  });
});

describe('BRF-066 DEL G: isStaleAnnualReportYear', () => {
  it('sprintuppdragets eget exempel: 2023 räknas som stale under 2026 (tröskel=3 år)', () => {
    expect(STALE_ANNUAL_REPORT_MAX_AGE_YEARS).toBe(3);
    expect(isStaleAnnualReportYear(2023, new Date('2026-06-15'))).toBe(true);
  });

  it('2024 räknas INTE som stale under 2026', () => {
    expect(isStaleAnnualReportYear(2024, new Date('2026-06-15'))).toBe(false);
  });

  it('null (ingen verifierad årsredovisning alls) räknas alltid som stale', () => {
    expect(isStaleAnnualReportYear(null, new Date('2026-06-15'))).toBe(true);
  });

  it('tröskeln är relativ till referensdatumet, inte ett hårdkodat kalenderår - samma avstånd gäller ett annat år', () => {
    expect(isStaleAnnualReportYear(2030, new Date('2033-01-01'))).toBe(true);
    expect(isStaleAnnualReportYear(2031, new Date('2033-01-01'))).toBe(false);
  });
});

describe('computeCoverageMatrix', () => {
  it('markerar en cell IMPORTED när ett Document med exakt typ+år finns', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2025 }],
      candidates: [],
    });
    expect(result.cells).toEqual([
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2025, status: 'IMPORTED' },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2024, status: 'MISSING' },
    ]);
  });

  it('markerar en cell PENDING när en PENDING-kandidat med exakt typ+år finns (men inget Document)', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025],
      documents: [],
      candidates: [
        {
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
          status: 'PENDING',
        },
      ],
    });
    expect(result.cells[0].status).toBe('PENDING');
  });

  it('en REJECTED-kandidat räknas INTE som täckning - cellen förblir MISSING', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025],
      documents: [],
      candidates: [
        {
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
          status: 'REJECTED',
        },
      ],
    });
    expect(result.cells[0].status).toBe('MISSING');
  });

  it('en FAILED-kandidat räknas INTE som täckning', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025],
      documents: [],
      candidates: [
        {
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
          status: 'FAILED',
        },
      ],
    });
    expect(result.cells[0].status).toBe('MISSING');
  });

  it('en kandidat med okänt år fyller ingen specifik årscell, men räknas separat per typ', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024],
      documents: [],
      candidates: [
        {
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: null,
          status: 'PENDING',
        },
      ],
    });
    expect(result.cells.every((c) => c.status === 'MISSING')).toBe(true);
    expect(result.unknownYearPendingByType.ANNUAL_REPORT).toBe(1);
  });

  it('IMPORTED vinner över PENDING om båda råkar finnas för samma cell', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2025 }],
      candidates: [
        {
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
          status: 'PENDING',
        },
      ],
    });
    expect(result.cells[0].status).toBe('IMPORTED');
  });

  it('en förvaltningsberättelse-kandidat fyller aldrig en årsredovisningscell', () => {
    const result = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'],
      priorityYears: [2025],
      documents: [],
      candidates: [
        {
          suggestedDocumentType: 'MANAGEMENT_REPORT',
          suggestedFiscalYear: 2025,
          status: 'PENDING',
        },
      ],
    });
    const arCell = result.cells.find((c) => c.documentType === 'ANNUAL_REPORT');
    const mrCell = result.cells.find(
      (c) => c.documentType === 'MANAGEMENT_REPORT',
    );
    expect(arCell?.status).toBe('MISSING');
    expect(mrCell?.status).toBe('PENDING');
  });
});

describe('selectActiveSearchTargets', () => {
  it('DEL 8: en BRF med 2025 redan täckt behöver INTE 2024/2023/2022 sökas aktivt', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024, 2023, 2022],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2025 }],
      candidates: [],
    });
    const targets = selectActiveSearchTargets(
      matrix,
      ['ANNUAL_REPORT'],
      [2025, 2024, 2023, 2022],
    );
    expect(targets).toEqual([]);
  });

  it('samlar in alla NYARE saknade år fram till det första täckta året, men inte äldre år bortom det', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024, 2023, 2022],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2023 }],
      candidates: [],
    });
    const targets = selectActiveSearchTargets(
      matrix,
      ['ANNUAL_REPORT'],
      [2025, 2024, 2023, 2022],
    );
    expect(targets).toEqual([
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2024 },
    ]);
  });

  it('om inget år är täckt söks samtliga prioriterade år (i ordning)', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024, 2023, 2022],
      documents: [],
      candidates: [],
    });
    const targets = selectActiveSearchTargets(
      matrix,
      ['ANNUAL_REPORT'],
      [2025, 2024, 2023, 2022],
    );
    expect(targets.map((t) => t.fiscalYear)).toEqual([2025, 2024, 2023, 2022]);
  });

  it('varje dokumenttyp utvärderas oberoende - årsredovisning täckt hindrar inte förvaltningsberättelsemål', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'],
      priorityYears: [2025, 2024],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2025 }],
      candidates: [],
    });
    const targets = selectActiveSearchTargets(
      matrix,
      ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'],
      [2025, 2024],
    );
    expect(targets).toEqual([
      { documentType: 'MANAGEMENT_REPORT', fiscalYear: 2025 },
      { documentType: 'MANAGEMENT_REPORT', fiscalYear: 2024 },
    ]);
  });

  it('en PENDING-kandidat räknas som täckning på samma sätt som IMPORTED', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024],
      documents: [],
      candidates: [
        {
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
          status: 'PENDING',
        },
      ],
    });
    const targets = selectActiveSearchTargets(
      matrix,
      ['ANNUAL_REPORT'],
      [2025, 2024],
    );
    expect(targets).toEqual([]);
  });
});

describe('selectMissingTargets', () => {
  it('returnerar mål i typ-ordning (ANNUAL_REPORT först) och sedan årsprioritetsordning', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'],
      priorityYears: [2025, 2024],
      documents: [],
      candidates: [],
    });
    const targets = selectMissingTargets(
      matrix,
      ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'],
      [2025, 2024],
    );
    expect(targets).toEqual([
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2024 },
      { documentType: 'MANAGEMENT_REPORT', fiscalYear: 2025 },
      { documentType: 'MANAGEMENT_REPORT', fiscalYear: 2024 },
    ]);
  });

  it('utelämnar redan täckta mål helt', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024, 2023],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2025 }],
      candidates: [],
    });
    const targets = selectMissingTargets(
      matrix,
      ['ANNUAL_REPORT'],
      [2025, 2024, 2023],
    );
    expect(targets).toEqual([
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2024 },
      { documentType: 'ANNUAL_REPORT', fiscalYear: 2023 },
    ]);
  });

  it('listar formellt kvarvarande år som mål även om ett nyare år redan är täckt - det faktiska "sluta söka äldre år"-beslutet fattas av pipelinens exekveringsloop (early-stop per typ, DEL 10), inte av detta rena read-model', () => {
    const matrix = computeCoverageMatrix({
      documentTypes: ['ANNUAL_REPORT'],
      priorityYears: [2025, 2024, 2023, 2022],
      documents: [{ documentType: 'ANNUAL_REPORT', fiscalYear: 2025 }],
      candidates: [],
    });
    const targets = selectMissingTargets(
      matrix,
      ['ANNUAL_REPORT'],
      [2025, 2024, 2023, 2022],
    );
    expect(targets.map((t) => t.fiscalYear)).toEqual([2024, 2023, 2022]);
  });
});

describe('computeMunicipalityCoverageSummaries', () => {
  const priorityYears = [2025, 2024, 2023, 2022];

  it('räknar verifierat/pending/saknas korrekt och räknar aldrig en PENDING-kandidat som täckning', () => {
    const result = computeMunicipalityCoverageSummaries({
      brfs: [
        { id: 'a', municipality: 'Göteborg' },
        { id: 'b', municipality: 'Göteborg' },
        { id: 'c', municipality: 'Göteborg' },
      ],
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'b',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2024,
        },
      ],
      priorityYears,
    });
    expect(result).toEqual([
      expect.objectContaining({
        municipality: 'Göteborg',
        brfTotal: 3,
        brfWithVerifiedAnnualReport: 1,
        brfWithPendingAnnualReportCandidateOnly: 1,
        brfMissingAnnualReportEntirely: 1,
        coveragePercent: expect.closeTo(33.3, 1),
      }),
    ]);
  });

  it('en BRF med BÅDE verifierat dokument och en PENDING-kandidat räknas endast som verifierad, aldrig dubbelt', () => {
    const result = computeMunicipalityCoverageSummaries({
      brfs: [{ id: 'a', municipality: 'Göteborg' }],
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'a',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2024,
        },
      ],
      priorityYears,
    });
    expect(result[0].brfWithVerifiedAnnualReport).toBe(1);
    expect(result[0].brfWithPendingAnnualReportCandidateOnly).toBe(0);
    expect(result[0].brfMissingAnnualReportEntirely).toBe(0);
  });

  it('byYear speglar samma verifierat/pending-only-princip per prioriterat år', () => {
    const result = computeMunicipalityCoverageSummaries({
      brfs: [
        { id: 'a', municipality: 'Göteborg' },
        { id: 'b', municipality: 'Göteborg' },
      ],
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'b',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
        },
      ],
      priorityYears,
    });
    const year2025 = result[0].byYear.find((y) => y.fiscalYear === 2025);
    expect(year2025).toEqual({
      fiscalYear: 2025,
      brfWithVerifiedDocument: 1,
      brfWithPendingCandidateOnly: 1,
    });
  });

  it('flera kommuner returneras sorterade och helt isolerade från varandra', () => {
    const result = computeMunicipalityCoverageSummaries({
      brfs: [
        { id: 'a', municipality: 'Mölndal' },
        { id: 'b', municipality: 'Askersund' },
      ],
      documents: [],
      pendingCandidates: [],
      priorityYears,
    });
    expect(result.map((r) => r.municipality)).toEqual(['Askersund', 'Mölndal']);
  });

  it('förvaltningsberättelse räknas separat från årsredovisning', () => {
    const result = computeMunicipalityCoverageSummaries({
      brfs: [{ id: 'a', municipality: 'Göteborg' }],
      documents: [
        { brfId: 'a', documentType: 'MANAGEMENT_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [],
      priorityYears,
    });
    expect(result[0].brfWithVerifiedManagementReport).toBe(1);
    expect(result[0].brfWithVerifiedAnnualReport).toBe(0);
  });
});

describe('BRF-040A: computeBrfDocumentCoverageRows (drill-down)', () => {
  const brfs = [
    { id: 'a', name: 'Brf A', municipality: 'Göteborg' },
    { id: 'b', name: 'Brf B', municipality: 'Göteborg' },
    { id: 'c', name: 'Brf C', municipality: 'Göteborg' },
  ];
  const priorityYears = [2025, 2024];

  it('filter=verified returnerar endast BRF med ett faktiskt importerat ANNUAL_REPORT', () => {
    const rows = computeBrfDocumentCoverageRows({
      brfs,
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'b',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
        },
      ],
      priorityYears,
      filter: 'verified',
    });
    expect(rows.map((r) => r.id)).toEqual(['a']);
  });

  it('filter=pendingOnly returnerar endast BRF med EN pending-kandidat och INGET importerat dokument', () => {
    const rows = computeBrfDocumentCoverageRows({
      brfs,
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'b',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
        },
      ],
      priorityYears,
      filter: 'pendingOnly',
    });
    expect(rows.map((r) => r.id)).toEqual(['b']);
  });

  it('filter=missing returnerar BRF utan vare sig importerat dokument eller pending-kandidat', () => {
    const rows = computeBrfDocumentCoverageRows({
      brfs,
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'b',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2025,
        },
      ],
      priorityYears,
      filter: 'missing',
    });
    expect(rows.map((r) => r.id)).toEqual(['c']);
  });

  it('en BRF med BÅDE ett importerat dokument OCH en pending-kandidat räknas som verified, ALDRIG dubbelt', () => {
    const rows = computeBrfDocumentCoverageRows({
      brfs: [{ id: 'a', name: 'Brf A', municipality: 'Göteborg' }],
      documents: [
        { brfId: 'a', documentType: 'ANNUAL_REPORT', fiscalYear: 2025 },
      ],
      pendingCandidates: [
        {
          brfId: 'a',
          suggestedDocumentType: 'ANNUAL_REPORT',
          suggestedFiscalYear: 2024,
        },
      ],
      priorityYears,
      filter: 'all',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].byYear).toEqual([
      { fiscalYear: 2025, status: 'IMPORTED' },
      { fiscalYear: 2024, status: 'PENDING' },
    ]);
  });

  it('filter=all returnerar samtliga BRF:er, sorterade på namn', () => {
    const rows = computeBrfDocumentCoverageRows({
      brfs,
      documents: [],
      pendingCandidates: [],
      priorityYears,
      filter: 'all',
    });
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});
