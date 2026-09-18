import { isBrowsableUrl } from '../external-sources/board-contact-provenance';
import {
  bucketFiscalYear,
  classifyDocumentDuplicates,
  classifyProvenanceGap,
  classifyReportRecency,
  classifySourceConfidence,
  classifyUnknownYearDocument,
  computeAcquisitionTier,
  computePriorityCoverage,
  computeYearCoverage,
  computeYearDistribution,
  extractPlausibleYearsFromText,
  GAP_GROUP_LABEL,
  LATEST_GROUP_LABEL,
  simulateEarlyStopQueries,
} from './annual-report-coverage-analysis';

describe('bucketFiscalYear', () => {
  it('bucketar kända prioritetsår och UNKNOWN för null', () => {
    expect(bucketFiscalYear(2025)).toBe('2025');
    expect(bucketFiscalYear(2022)).toBe('2022');
    expect(bucketFiscalYear(2019)).toBe('OLDER');
    expect(bucketFiscalYear(null)).toBe('UNKNOWN');
    expect(bucketFiscalYear(undefined)).toBe('UNKNOWN');
  });
});

describe('computeYearDistribution', () => {
  it('skiljer dokumentantal från unikt BRF-antal', () => {
    const rows = [
      { brfId: 'a', fiscalYear: 2025 },
      { brfId: 'a', fiscalYear: 2025 }, // BRF a har två dokument för 2025
      { brfId: 'b', fiscalYear: 2025 },
      { brfId: 'c', fiscalYear: null },
    ];
    const dist = computeYearDistribution(rows);
    const y2025 = dist.find((d) => d.bucket === '2025')!;
    expect(y2025.documents).toBe(3);
    expect(y2025.uniqueBrfs).toBe(2);
    const unknown = dist.find((d) => d.bucket === 'UNKNOWN')!;
    expect(unknown.documents).toBe(1);
    expect(unknown.uniqueBrfs).toBe(1);
  });
});

describe('computeYearCoverage', () => {
  it('beräknar procent korrekt', () => {
    const result = computeYearCoverage(2025, 200, 50);
    expect(result.brfWithoutReport).toBe(150);
    expect(result.coveragePercent).toBe(25);
  });

  it('hanterar noll-denominator utan NaN', () => {
    const result = computeYearCoverage(2025, 0, 0);
    expect(result.coveragePercent).toBeNull();
    expect(Number.isNaN(result.coveragePercent)).toBe(false);
  });
});

describe('classifyReportRecency', () => {
  it('väljer alltid det NYASTE kända året, oavsett ordning i indata', () => {
    expect(classifyReportRecency([2022, 2025, 2023])).toBe('Y2025');
    expect(classifyReportRecency([2022, 2023])).toBe('Y2023');
    expect(classifyReportRecency([2022])).toBe('Y2022');
  });

  it('duplicerade dokument för SAMMA år inflaterar aldrig gruppen (fortfarande bara en RecencyGroup)', () => {
    // Två Document-rader för samma BRF och år (t.ex. en POSSIBLE_DUPLICATE)
    // ska ge exakt samma klassificering som en enda rad - täckning per BRF
    // dedupliceras by construction (aldrig räknat två gånger).
    expect(classifyReportRecency([2025, 2025])).toBe('Y2025');
  });

  it('OLDER när äldsta kända år finns men inget prioriterat år', () => {
    expect(classifyReportRecency([2019, 2015])).toBe('OLDER');
  });

  it('UNKNOWN_ONLY när minst en rapport finns men inget år är känt', () => {
    expect(classifyReportRecency([null, null])).toBe('UNKNOWN_ONLY');
  });

  it('NONE när inga årsredovisningar alls finns', () => {
    expect(classifyReportRecency([])).toBe('NONE');
  });

  it('DEL4/DEL7: samma RecencyGroup mappar deterministiskt till båda etikettuppsättningarna', () => {
    const group = classifyReportRecency([2024]);
    expect(LATEST_GROUP_LABEL[group]).toBe('LATEST_2024');
    expect(GAP_GROUP_LABEL[group]).toBe('MISSING_2025_HAS_2024');
  });
});

describe('computePriorityCoverage', () => {
  it('summerar utan dubbelräkning över samtliga grupper', () => {
    const groups = [
      'Y2025',
      'Y2024',
      'Y2023',
      'Y2022',
      'OLDER',
      'UNKNOWN_ONLY',
      'NONE',
    ] as const;
    const summary = computePriorityCoverage(groups);
    expect(summary.BRF_WITH_AT_LEAST_ONE_2022_2025_REPORT).toBe(4);
    expect(summary.BRF_WITH_ONLY_OLDER_REPORTS).toBe(1);
    expect(summary.BRF_WITH_ONLY_UNKNOWN_YEAR_REPORTS).toBe(1);
    expect(summary.BRF_WITH_NO_REPORT_AT_ALL).toBe(1);
    expect(summary.BRF_WITH_NO_2022_2025_REPORT).toBe(3);
    // Ingen BRF räknas i mer än en delmängd.
    expect(
      summary.BRF_WITH_AT_LEAST_ONE_2022_2025_REPORT +
        summary.BRF_WITH_NO_2022_2025_REPORT,
    ).toBe(groups.length);
  });
});

describe('classifySourceConfidence', () => {
  const base = {
    hasExactPriorDocumentSource: false,
    hasVerifiedOfficialWebsite: false,
    hasBoardOrContactWebsiteSource: false,
    hasManagingAgentUrlSource: false,
    hasAnyOtherStoredUrl: false,
  };

  it('HIGH via exakt tidigare dokumentkälla', () => {
    expect(
      classifySourceConfidence({ ...base, hasExactPriorDocumentSource: true }),
    ).toBe('HIGH_CONFIDENCE_SOURCE');
  });

  it('HIGH via verifierad officiell webbplats', () => {
    expect(
      classifySourceConfidence({ ...base, hasVerifiedOfficialWebsite: true }),
    ).toBe('HIGH_CONFIDENCE_SOURCE');
  });

  it('MEDIUM via board/contact-webbkälla', () => {
    expect(
      classifySourceConfidence({
        ...base,
        hasBoardOrContactWebsiteSource: true,
      }),
    ).toBe('MEDIUM_CONFIDENCE_SOURCE');
  });

  it('MEDIUM via förvaltar-URL', () => {
    expect(
      classifySourceConfidence({ ...base, hasManagingAgentUrlSource: true }),
    ).toBe('MEDIUM_CONFIDENCE_SOURCE');
  });

  it('LOW via annan lagrad URL', () => {
    expect(
      classifySourceConfidence({ ...base, hasAnyOtherStoredUrl: true }),
    ).toBe('LOW_CONFIDENCE_SOURCE');
  });

  it('UNKNOWN när ingen konkret källa finns', () => {
    expect(classifySourceConfidence(base)).toBe('UNKNOWN_SOURCE');
  });

  it('HIGH vinner alltid över lägre signaler (prioritetsordning)', () => {
    expect(
      classifySourceConfidence({
        ...base,
        hasVerifiedOfficialWebsite: true,
        hasAnyOtherStoredUrl: true,
        hasBoardOrContactWebsiteSource: true,
      }),
    ).toBe('HIGH_CONFIDENCE_SOURCE');
  });
});

describe('computeAcquisitionTier', () => {
  const base = {
    isActive: true,
    missing2025: false,
    missing2024: false,
    missing2023: false,
    missing2022: false,
    sourceConfidence: 'UNKNOWN_SOURCE' as const,
  };

  it('inaktiv BRF exkluderas alltid, oavsett övriga signaler', () => {
    const result = computeAcquisitionTier({
      ...base,
      isActive: false,
      missing2025: true,
      sourceConfidence: 'HIGH_CONFIDENCE_SOURCE',
    });
    expect(result.tier).toBeNull();
    expect(result.excludedReason).toBe('INACTIVE');
  });

  it('BRF med samtliga fyra prioriterade år exkluderas som COMPLETE', () => {
    const result = computeAcquisitionTier(base);
    expect(result.tier).toBeNull();
    expect(result.excludedReason).toBe('COMPLETE');
  });

  it('P1: saknar 2025 + HIGH_CONFIDENCE', () => {
    expect(
      computeAcquisitionTier({
        ...base,
        missing2025: true,
        sourceConfidence: 'HIGH_CONFIDENCE_SOURCE',
      }).tier,
    ).toBe('P1');
  });

  it('P2: har 2025 men saknar 2024 + HIGH_CONFIDENCE', () => {
    expect(
      computeAcquisitionTier({
        ...base,
        missing2024: true,
        sourceConfidence: 'HIGH_CONFIDENCE_SOURCE',
      }).tier,
    ).toBe('P2');
  });

  it('P1 vinner alltid över P2-P4 när flera år saknas samtidigt (prioritetsordning 2025→2024→2023→2022)', () => {
    expect(
      computeAcquisitionTier({
        ...base,
        missing2025: true,
        missing2024: true,
        missing2023: true,
        missing2022: true,
        sourceConfidence: 'HIGH_CONFIDENCE_SOURCE',
      }).tier,
    ).toBe('P1');
  });

  it('P5: MEDIUM_CONFIDENCE när något prioriterat år saknas', () => {
    expect(
      computeAcquisitionTier({
        ...base,
        missing2022: true,
        sourceConfidence: 'MEDIUM_CONFIDENCE_SOURCE',
      }).tier,
    ).toBe('P5');
  });

  it('P6: kräver search (LOW/UNKNOWN confidence)', () => {
    expect(
      computeAcquisitionTier({
        ...base,
        missing2025: true,
        sourceConfidence: 'UNKNOWN_SOURCE',
      }).tier,
    ).toBe('P6');
    expect(
      computeAcquisitionTier({
        ...base,
        missing2025: true,
        sourceConfidence: 'LOW_CONFIDENCE_SOURCE',
      }).tier,
    ).toBe('P6');
  });
});

describe('simulateEarlyStopQueries (LATEST_ONLY vs MULTI_YEAR)', () => {
  it('LATEST_ONLY stannar direkt vid 2025 (1 försök) för en BRF som har 2025', () => {
    const result = simulateEarlyStopQueries(['Y2025']);
    expect(result.multiYearAttempts).toBe(4);
    expect(result.latestOnlyAttempts).toBe(1);
    expect(result.attemptsSavedByEarlyStop).toBe(3);
  });

  it('MULTI_YEAR-antagandet är alltid 4 försök per BRF oavsett utfall', () => {
    const result = simulateEarlyStopQueries(['Y2025', 'NONE', 'OLDER']);
    expect(result.multiYearAttempts).toBe(12);
  });

  it('en BRF utan lokalt känt prioritetsår (NONE) sparar inget - samtliga 4 försök krävs i båda lägena', () => {
    const result = simulateEarlyStopQueries(['NONE']);
    expect(result.latestOnlyAttempts).toBe(4);
    expect(result.attemptsSavedByEarlyStop).toBe(0);
  });

  it('hanterar tom population utan division med noll', () => {
    const result = simulateEarlyStopQueries([]);
    expect(result.percentSaved).toBeNull();
  });
});

describe('classifyDocumentDuplicates', () => {
  it('CONFIRMED_DUPLICATE endast för identisk filhash (kan bara ske över olika BRF, se schema-unikhet)', () => {
    const docs = [
      { documentId: 'd1', brfId: 'brf-a', fiscalYear: 2025, fileHash: 'H1' },
      { documentId: 'd2', brfId: 'brf-b', fiscalYear: 2025, fileHash: 'H1' },
    ];
    const result = classifyDocumentDuplicates(docs);
    expect(result.get('d1')).toBe('CONFIRMED_DUPLICATE');
    expect(result.get('d2')).toBe('CONFIRMED_DUPLICATE');
  });

  it('POSSIBLE_DUPLICATE för samma BRF+år men olika filhash', () => {
    const docs = [
      { documentId: 'd1', brfId: 'brf-a', fiscalYear: 2025, fileHash: 'H1' },
      { documentId: 'd2', brfId: 'brf-a', fiscalYear: 2025, fileHash: 'H2' },
    ];
    const result = classifyDocumentDuplicates(docs);
    expect(result.get('d1')).toBe('POSSIBLE_DUPLICATE');
    expect(result.get('d2')).toBe('POSSIBLE_DUPLICATE');
  });

  it('UNIQUE för normala, distinkta dokument', () => {
    const docs = [
      { documentId: 'd1', brfId: 'brf-a', fiscalYear: 2025, fileHash: 'H1' },
      { documentId: 'd2', brfId: 'brf-a', fiscalYear: 2024, fileHash: 'H2' },
    ];
    const result = classifyDocumentDuplicates(docs);
    expect(result.get('d1')).toBe('UNIQUE');
    expect(result.get('d2')).toBe('UNIQUE');
  });

  it('okänt fiscalYear grupperas aldrig ihop som POSSIBLE_DUPLICATE (skulle annars ge falska positiva)', () => {
    const docs = [
      { documentId: 'd1', brfId: 'brf-a', fiscalYear: null, fileHash: 'H1' },
      { documentId: 'd2', brfId: 'brf-a', fiscalYear: null, fileHash: 'H2' },
    ];
    const result = classifyDocumentDuplicates(docs);
    expect(result.get('d1')).toBe('UNIQUE');
    expect(result.get('d2')).toBe('UNIQUE');
  });
});

describe('classifyUnknownYearDocument / extractPlausibleYearsFromText', () => {
  it('YEAR_DETERMINISTIC när exakt en suggestedFiscalYear finns', () => {
    expect(
      classifyUnknownYearDocument({
        suggestedFiscalYears: [2023],
        titleYearMatches: [],
      }),
    ).toBe('YEAR_DETERMINISTIC');
  });

  it('YEAR_POSSIBLE när flera oense suggestedFiscalYears men en titel-ledtråd finns', () => {
    expect(
      classifyUnknownYearDocument({
        suggestedFiscalYears: [2022, 2023],
        titleYearMatches: [2023],
      }),
    ).toBe('YEAR_POSSIBLE');
  });

  it('YEAR_UNKNOWN när ingen ledtråd alls finns', () => {
    expect(
      classifyUnknownYearDocument({
        suggestedFiscalYears: [],
        titleYearMatches: [],
      }),
    ).toBe('YEAR_UNKNOWN');
  });

  it('extraherar plausibla årtal ur en titel, ignorerar orimliga tal', () => {
    expect(
      extractPlausibleYearsFromText('Årsredovisning_2023_slutlig_v2.pdf'),
    ).toEqual([2023]);
    expect(extractPlausibleYearsFromText('dokument_utan_arstal.pdf')).toEqual(
      [],
    );
  });
});

describe('classifyProvenanceGap + isBrowsableUrl (pseudo-URL-skydd, DEL 23)', () => {
  it('SOURCE_UNKNOWN när origin är UNKNOWN', () => {
    expect(
      classifyProvenanceGap({ origin: 'UNKNOWN', hasBrowsableUrl: false }),
    ).toBe('SOURCE_UNKNOWN');
  });

  it('SOURCE_KNOWN_BUT_NOT_BROWSABLE när källan är känd men ingen klickbar URL finns', () => {
    expect(
      classifyProvenanceGap({ origin: 'CANONICAL', hasBrowsableUrl: false }),
    ).toBe('SOURCE_KNOWN_BUT_NOT_BROWSABLE');
  });

  it('BROWSABLE när källan är känd och klickbar', () => {
    expect(
      classifyProvenanceGap({ origin: 'CANONICAL', hasBrowsableUrl: true }),
    ).toBe('BROWSABLE');
  });

  it('en scb://-pseudo-URL är ALDRIG browsable (återanvänder BRF-093:s isBrowsableUrl direkt, ingen ny parallell kontroll)', () => {
    expect(isBrowsableUrl('scb://je/hamtaforetag?OrgNr=1234567890')).toBe(
      false,
    );
    expect(isBrowsableUrl('https://example-brf.se/dokument.pdf')).toBe(true);
  });
});
