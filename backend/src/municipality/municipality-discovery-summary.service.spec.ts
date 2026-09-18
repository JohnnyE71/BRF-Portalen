import {
  computeNationalPopulationTotal,
  MunicipalityDiscoverySummary,
} from './municipality-discovery-summary.service';

/**
 * BRF-075 DEL 8/20: ren, synkron enhetstestning av den kanoniska
 * nationella SCB-summan - inget DB-beroende (till skillnad från
 * municipality-discovery-summary.service.integration.spec.ts, som testar
 * list() mot en riktig databas). Testar EXAKT de tre riskerna sprinten
 * skulle stänga: (1) ANALYZED-only ska INTE påverka summan (den gamla
 * getGlobalCoverage()-fällan), (2) COUNT_ONLY-kommuner ska räknas med,
 * (3) en kommun helt utan känd count (`officialPopulation: null`) ska
 * varken bidra till summan eller räknas som "med count".
 */
function row(
  overrides: Partial<MunicipalityDiscoverySummary>,
): MunicipalityDiscoverySummary {
  return {
    municipalityCode: '0000',
    municipalityName: 'Testkommun',
    countyName: null,
    officialPopulation: null,
    coverageStatus: null,
    registeredBrfCount: 0,
    knownCandidateCount: 0,
    lastCountedAt: null,
    ...overrides,
  };
}

describe('computeNationalPopulationTotal (BRF-075 DEL 8)', () => {
  it('summerar officialPopulation över SAMTLIGA kommuner med en count, oavsett coverageStatus (ANALYZED-only-fällan)', () => {
    const rows = [
      row({
        municipalityCode: '1',
        officialPopulation: 1000,
        coverageStatus: 'ANALYZED',
      }),
      row({
        municipalityCode: '2',
        officialPopulation: 500,
        coverageStatus: 'COUNT_ONLY',
      }),
      row({
        municipalityCode: '3',
        officialPopulation: 200,
        coverageStatus: 'STALE',
      }),
      row({
        municipalityCode: '4',
        officialPopulation: 50,
        coverageStatus: 'ERROR',
      }),
    ];
    const result = computeNationalPopulationTotal(rows);
    // Om ANALYZED-only-fällan smugit sig in hade detta bara blivit 1000.
    expect(result.totalOfficialPopulation).toBe(1750);
    expect(result.municipalitiesWithCount).toBe(4);
    expect(result.totalMunicipalities).toBe(4);
  });

  it('en kommun helt utan känd count (officialPopulation=null) bidrar 0 till summan och räknas INTE som "med count"', () => {
    const rows = [
      row({
        municipalityCode: '1',
        officialPopulation: 1000,
        coverageStatus: 'ANALYZED',
      }),
      row({
        municipalityCode: '2',
        officialPopulation: null,
        coverageStatus: null,
      }),
    ];
    const result = computeNationalPopulationTotal(rows);
    expect(result.totalOfficialPopulation).toBe(1000);
    expect(result.municipalitiesWithCount).toBe(1);
    expect(result.totalMunicipalities).toBe(2);
  });

  it('en tom lista ger 0/0/0, kraschar aldrig (division-by-zero-fri)', () => {
    const result = computeNationalPopulationTotal([]);
    expect(result).toEqual({
      totalOfficialPopulation: 0,
      municipalitiesWithCount: 0,
      totalMunicipalities: 0,
    });
  });

  it('en officialPopulation=0 (genuint 0, inte okänt) räknas SOM en count, inte som null', () => {
    const rows = [
      row({
        municipalityCode: '1',
        officialPopulation: 0,
        coverageStatus: 'ANALYZED',
      }),
    ];
    const result = computeNationalPopulationTotal(rows);
    expect(result.totalOfficialPopulation).toBe(0);
    expect(result.municipalitiesWithCount).toBe(1);
  });
});
