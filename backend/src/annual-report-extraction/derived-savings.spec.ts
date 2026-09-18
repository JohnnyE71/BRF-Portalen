import {
  computeDerivedSavingsPerSqm,
  extractDepreciationKr,
  extractExpensedPlannedMaintenanceKr,
} from './derived-savings';

/**
 * BRF-035 DEL 6-8: tester mot RIKTIGA meningar (Riksbyggen Göteborgshus 14,
 * Brf Matrosen - BRF-030:s benchmark-population).
 */
describe('extractDepreciationKr', () => {
  it('extraherar avskrivningar från "I resultatet ingår avskrivningar med X tkr" (Riksbyggen Göteborgshus 14)', () => {
    expect(
      extractDepreciationKr(
        'I resultatet ingår avskrivningar med 1 499 tkr, exkluderar man avskrivningarna blir resultatet 4 880 tkr.',
      ),
    ).toBe(1499000);
  });

  it('extraherar avskrivningar från samma mönster (Brf Matrosen)', () => {
    expect(
      extractDepreciationKr(
        'I resultatet ingår avskrivningar med 1 786 tkr, exkluderar man avskrivningarna blir resultatet 3 534 tkr.',
      ),
    ).toBe(1786000);
  });

  it('ger undefined (NOT_FOUND) för text utan denna mening - gissar inte', () => {
    expect(
      extractDepreciationKr('Styrelsen har haft 12 sammanträden.'),
    ).toBeUndefined();
  });
});

describe('extractExpensedPlannedMaintenanceKr', () => {
  it('extraherar kostnadsfört planerat underhåll (Riksbyggen Göteborgshus 14)', () => {
    expect(
      extractExpensedPlannedMaintenanceKr(
        'Av det totala underhållet har 328 tkr kostnadsförts i resultaträkningen, medan resterande 6 253 tkr har aktiverats.',
      ),
    ).toBe(328000);
  });

  it('ger undefined (NOT_FOUND) för text utan denna mening', () => {
    expect(
      extractExpensedPlannedMaintenanceKr(
        'Styrelsen har haft 12 sammanträden.',
      ),
    ).toBeUndefined();
  });
});

describe('computeDerivedSavingsPerSqm', () => {
  it('beräknar sparande/m² när samtliga fyra termer finns', () => {
    const result = computeDerivedSavingsPerSqm({
      resultAfterFinancialItemsKr: 3380562,
      depreciationKr: 1499000,
      expensedPlannedMaintenanceKr: 328000,
      totalAreaSqm: 17617, // 15 558 (bostadsarea) + 2 059 (lokalarea)
    });
    expect(result).toBeDefined();
    expect(result?.derived).toBe(true);
    expect(result?.savingsPerSqm).toBe(
      Math.round((3380562 + 1499000 + 328000) / 17617),
    );
  });

  // BRF-035 DEL 6: precision > recall - saknas NÅGON av de fyra termerna
  // (vanligast: expensedPlannedMaintenanceKr, extremt sällan tydligt
  // angiven i korpusen) ska INGEN DERIVED-observation skapas, ALDRIG en
  // ofullständig/felaktig beräkning.
  it('returnerar undefined om expensedPlannedMaintenanceKr saknas - beräknar ALDRIG en ofullständig formel', () => {
    const result = computeDerivedSavingsPerSqm({
      resultAfterFinancialItemsKr: 3380562,
      depreciationKr: 1499000,
      totalAreaSqm: 17617,
    });
    expect(result).toBeUndefined();
  });

  it('returnerar undefined om totalAreaSqm saknas', () => {
    const result = computeDerivedSavingsPerSqm({
      resultAfterFinancialItemsKr: 3380562,
      depreciationKr: 1499000,
      expensedPlannedMaintenanceKr: 328000,
    });
    expect(result).toBeUndefined();
  });
});
