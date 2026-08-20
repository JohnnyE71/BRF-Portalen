import { computeDerivedPrices } from './price-calculation';

describe('computeDerivedPrices', () => {
  it('räknar ut totalt/mån och totalt/år från pris per lägenhet (sprintens exempel)', () => {
    const result = computeDerivedPrices(
      { amount: 129, unit: 'PER_APARTMENT_MONTH' },
      199,
    );
    expect(result).toEqual([
      {
        unit: 'TOTAL_MONTH',
        dataQuality: 'CALCULATED',
        amount: 25671,
        basis: {
          sourceAmount: 129,
          sourceUnit: 'PER_APARTMENT_MONTH',
          apartmentCount: 199,
        },
      },
      {
        unit: 'TOTAL_YEAR',
        dataQuality: 'CALCULATED',
        amount: 308052,
        basis: {
          sourceAmount: 129,
          sourceUnit: 'PER_APARTMENT_MONTH',
          apartmentCount: 199,
        },
      },
    ]);
  });

  it('gissar ALDRIG ett totalpris om apartmentCount saknas (krav #11)', () => {
    expect(
      computeDerivedPrices({ amount: 129, unit: 'PER_APARTMENT_MONTH' }, null),
    ).toEqual([]);
  });

  it('gissar inte heller om apartmentCount är 0', () => {
    expect(
      computeDerivedPrices({ amount: 129, unit: 'PER_APARTMENT_MONTH' }, 0),
    ).toEqual([]);
  });

  it('räknar TOTAL_MONTH -> TOTAL_YEAR alltid, och per lägenhet om känt', () => {
    const withApartments = computeDerivedPrices(
      { amount: 25671, unit: 'TOTAL_MONTH' },
      199,
    );
    expect(withApartments.map((r) => r.unit)).toEqual([
      'TOTAL_YEAR',
      'PER_APARTMENT_MONTH',
    ]);
    expect(withApartments[0].amount).toBe(308052);
    expect(withApartments[1].amount).toBe(129);

    const withoutApartments = computeDerivedPrices(
      { amount: 25671, unit: 'TOTAL_MONTH' },
      null,
    );
    expect(withoutApartments.map((r) => r.unit)).toEqual(['TOTAL_YEAR']);
  });

  it('räknar TOTAL_YEAR -> TOTAL_MONTH alltid, och per lägenhet om känt', () => {
    const result = computeDerivedPrices(
      { amount: 308052, unit: 'TOTAL_YEAR' },
      199,
    );
    expect(result).toEqual([
      {
        unit: 'TOTAL_MONTH',
        dataQuality: 'CALCULATED',
        amount: 25671,
        basis: {
          sourceAmount: 308052,
          sourceUnit: 'TOTAL_YEAR',
          apartmentCount: 199,
        },
      },
      {
        unit: 'PER_APARTMENT_MONTH',
        dataQuality: 'CALCULATED',
        amount: 129,
        basis: {
          sourceAmount: 308052,
          sourceUnit: 'TOTAL_YEAR',
          apartmentCount: 199,
        },
      },
    ]);
  });

  it('avrundar till 2 decimaler', () => {
    const result = computeDerivedPrices(
      { amount: 100, unit: 'PER_APARTMENT_MONTH' },
      3,
    );
    expect(result[0].amount).toBe(300);
    const result2 = computeDerivedPrices(
      { amount: 100.336, unit: 'PER_APARTMENT_MONTH' },
      3,
    );
    expect(result2[0].amount).toBe(301.01);
  });

  it('varje beräknat värde är tydligt märkt dataQuality=CALCULATED, aldrig SOURCE', () => {
    const result = computeDerivedPrices(
      { amount: 129, unit: 'PER_APARTMENT_MONTH' },
      199,
    );
    expect(result.every((r) => r.dataQuality === 'CALCULATED')).toBe(true);
  });
});
