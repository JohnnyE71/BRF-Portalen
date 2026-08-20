import { PriceUnit } from '../../generated/prisma/client';

export interface DerivedPrice {
  unit: PriceUnit;
  /** Alltid `CALCULATED` - ett beräknat värde presenteras aldrig som SOURCE. */
  dataQuality: 'CALCULATED';
  amount: number;
  /** Vilka tal beräkningen faktiskt utgick från - visas alltid tillsammans med värdet (krav #11). */
  basis: {
    sourceAmount: number;
    sourceUnit: PriceUnit;
    apartmentCount: number | null;
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Räknar ut de ANDRA prisrepresentationerna givet en explicit inmatad
 * SOURCE-prisrad (`amount`/`unit`) och föreningens `apartmentCount`.
 * Beräknar INGET och lagrar INGET i databasen - detta är en ren
 * presentationsfunktion (BRF-006 krav #9: "undvik att lagra samma
 * ekonomiska värde på flera ställen om det går att beräkna"). Anropas vid
 * läsning av `agreement.service.ts` för att bygga `derivedPrices` i API-svaret.
 *
 * Om `apartmentCount` saknas och det behövs för att räkna om
 * PER_APARTMENT_MONTH → total, returneras INGET totalpris - det gissas
 * aldrig (krav #11).
 */
export function computeDerivedPrices(
  source: { amount: number; unit: PriceUnit },
  apartmentCount: number | null,
): DerivedPrice[] {
  const basisOf = (): DerivedPrice['basis'] => ({
    sourceAmount: source.amount,
    sourceUnit: source.unit,
    apartmentCount,
  });

  if (source.unit === 'PER_APARTMENT_MONTH') {
    if (!apartmentCount || apartmentCount <= 0) return [];
    const totalMonth = round2(source.amount * apartmentCount);
    return [
      {
        unit: 'TOTAL_MONTH',
        dataQuality: 'CALCULATED',
        amount: totalMonth,
        basis: basisOf(),
      },
      {
        unit: 'TOTAL_YEAR',
        dataQuality: 'CALCULATED',
        amount: round2(totalMonth * 12),
        basis: basisOf(),
      },
    ];
  }

  if (source.unit === 'TOTAL_MONTH') {
    const results: DerivedPrice[] = [
      {
        unit: 'TOTAL_YEAR',
        dataQuality: 'CALCULATED',
        amount: round2(source.amount * 12),
        basis: basisOf(),
      },
    ];
    if (apartmentCount && apartmentCount > 0) {
      results.push({
        unit: 'PER_APARTMENT_MONTH',
        dataQuality: 'CALCULATED',
        amount: round2(source.amount / apartmentCount),
        basis: basisOf(),
      });
    }
    return results;
  }

  // TOTAL_YEAR
  const totalMonth = round2(source.amount / 12);
  const results: DerivedPrice[] = [
    {
      unit: 'TOTAL_MONTH',
      dataQuality: 'CALCULATED',
      amount: totalMonth,
      basis: basisOf(),
    },
  ];
  if (apartmentCount && apartmentCount > 0) {
    results.push({
      unit: 'PER_APARTMENT_MONTH',
      dataQuality: 'CALCULATED',
      amount: round2(totalMonth / apartmentCount),
      basis: basisOf(),
    });
  }
  return results;
}
