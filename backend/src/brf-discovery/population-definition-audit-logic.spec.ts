import {
  classifyOutsideScbReason,
  computeExplanationRate,
  computeIllustrativeExtrapolation,
  computeMunicipalityComparison,
  isLabelMisleading,
  safeRatioPercent,
} from './population-definition-audit-logic';

describe('safeRatioPercent (DEL 31/35)', () => {
  it('beräknar procent korrekt', () => {
    expect(safeRatioPercent(1877, 1574)).toBe(119.3);
  });
  it('nämnare=0 ger null, aldrig NaN/Infinity', () => {
    const result = safeRatioPercent(5, 0);
    expect(result).toBeNull();
    expect(Number.isNaN(result)).toBe(false);
  });
  it('täljare=0 ger 0, inte null', () => {
    expect(safeRatioPercent(0, 100)).toBe(0);
  });
});

describe('computeMunicipalityComparison (DEL 10)', () => {
  it('Göteborg-fallet: portal och aktiva överstiger SCB-referensen (>100%)', () => {
    const result = computeMunicipalityComparison({
      municipality: 'Göteborg',
      portalTotal: 1879,
      verifiedActive: 1877,
      scbReference: 1574,
    });
    expect(result.portalToScbPercent).toBe(119.4);
    expect(result.activeToScbPercent).toBe(119.3);
  });

  it('saknad SCB-referens (null) ger null-kvoter, kraschar aldrig', () => {
    const result = computeMunicipalityComparison({
      municipality: 'Okänd kommun',
      portalTotal: 10,
      verifiedActive: 10,
      scbReference: null,
    });
    expect(result.portalToScbPercent).toBeNull();
    expect(result.activeToScbPercent).toBeNull();
  });
});

describe('classifyOutsideScbReason (DEL 13) - mappar ENDAST redan lagrade reasonCode, gissar aldrig', () => {
  it('INACTIVE -> SCB_STATUS_POPULATION_EXCLUDED', () => {
    expect(classifyOutsideScbReason('INACTIVE')).toBe(
      'SCB_STATUS_POPULATION_EXCLUDED',
    );
  });
  it('DIFFERENT_MUNICIPALITY -> SCB_OTHER_MUNICIPALITY', () => {
    expect(classifyOutsideScbReason('DIFFERENT_MUNICIPALITY')).toBe(
      'SCB_OTHER_MUNICIPALITY',
    );
  });
  it('NOT_FOUND_IN_SCB -> SCB_NOT_PRESENT', () => {
    expect(classifyOutsideScbReason('NOT_FOUND_IN_SCB')).toBe(
      'SCB_NOT_PRESENT',
    );
  });
  it('null (aldrig kontrollerad) -> UNEXPLAINED, ALDRIG en gissad förklaring', () => {
    expect(classifyOutsideScbReason(null)).toBe('UNEXPLAINED');
  });
  it('en okänd, tidigare ej observerad kod -> OTHER_EXPLAINED (inte UNEXPLAINED - den ÄR faktiskt förklarad, bara inte i vår kända lista)', () => {
    expect(classifyOutsideScbReason('SOME_FUTURE_CODE')).toBe(
      'OTHER_EXPLAINED',
    );
  });
});

describe('computeExplanationRate (DEL 13)', () => {
  it('räknar explained/unexplained korrekt utan dubbelräkning', () => {
    const result = computeExplanationRate([
      'SCB_STATUS_POPULATION_EXCLUDED',
      'SCB_STATUS_POPULATION_EXCLUDED',
      'SCB_OTHER_MUNICIPALITY',
      'UNEXPLAINED',
    ]);
    expect(result.explained).toBe(3);
    expect(result.unexplained).toBe(1);
    expect(result.total).toBe(4);
    expect(result.explainedPercent).toBe(75);
  });

  it('tom lista ger 0/0/0 och null-procent, kraschar aldrig', () => {
    const result = computeExplanationRate([]);
    expect(result).toEqual({
      explained: 0,
      unexplained: 0,
      total: 0,
      explainedPercent: null,
    });
  });
});

describe('computeIllustrativeExtrapolation (DEL 19) - ALLTID explicit märkt', () => {
  it('beräknar och märker resultatet otvetydigt som illustrativt', () => {
    const result = computeIllustrativeExtrapolation(
      24911,
      119.3,
      'Göteborgs aktiva/SCB-kvot',
    );
    expect(result.label).toBe('ILLUSTRATIVE_EXTRAPOLATION');
    expect(result.value).toBe(Math.round(24911 * 1.193));
    expect(result.basis).toContain('Göteborg');
  });
});

describe('isLabelMisleading (DEL 22/23)', () => {
  it('flaggar en etikett som påstår fullständighet ("alla BRF i Sverige")', () => {
    expect(isLabelMisleading('Alla BRF i Sverige')).toBe(true);
    expect(
      isLabelMisleading('Antal alla bostadsrättsföreningar i Sverige'),
    ).toBe(true);
  });
  it('flaggar INTE en redan precis etikett ("BRF enligt SCB")', () => {
    expect(isLabelMisleading('BRF enligt SCB')).toBe(false);
    expect(isLabelMisleading('Verifierat aktiva BRF')).toBe(false);
  });
});
