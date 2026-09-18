import {
  classifyAddressSourceConflict,
  describeAddressSourceConflict,
} from './address-source-conflict-taxonomy';
import {
  normalizePhysicalAddress,
  NormalizedStreetAddress,
} from '../address-shape';

function norm(
  street: string,
  postalCode = '41135',
  postalCity = 'GÖTEBORG',
): NormalizedStreetAddress {
  const n = normalizePhysicalAddress({
    careOf: null,
    street,
    postalCode,
    postalCity,
  });
  if (!n) throw new Error(`test fixture ogiltig: ${street}`);
  return n;
}

describe('BRF-145: classifyAddressSourceConflict()', () => {
  it('samma gata, olika husnummer ⇒ SAME_STREET_DIFFERENT_NUMBER', () => {
    expect(
      classifyAddressSourceConflict(
        norm('Åbybergsgatan 47'),
        norm('Åbybergsgatan 49'),
      ),
    ).toBe('SAME_STREET_DIFFERENT_NUMBER');
  });

  it('samma gata/husnummer, olika suffix ⇒ SAME_STREET_DIFFERENT_NUMBER', () => {
    expect(
      classifyAddressSourceConflict(
        norm('Sveagatan 2 A'),
        norm('Sveagatan 2 B'),
      ),
    ).toBe('SAME_STREET_DIFFERENT_NUMBER');
  });

  it('olika gatunamn ⇒ DIFFERENT_STREET', () => {
    expect(
      classifyAddressSourceConflict(
        norm('Stampgatan 46'),
        norm('Godhemsgatan 13'),
      ),
    ).toBe('DIFFERENT_STREET');
  });

  it('identisk gata/husnummer/suffix ⇒ OTHER (t.ex. endast postnummer skiljer - hanteras av postal-toleransen, inte denna taxonomi)', () => {
    expect(
      classifyAddressSourceConflict(
        norm('Kristinelundsgatan 5', '41135'),
        norm('Kristinelundsgatan 5', '41137'),
      ),
    ).toBe('OTHER');
  });
});

describe('BRF-145: describeAddressSourceConflict()', () => {
  it('ger en läsbar svensk beskrivning för DIFFERENT_STREET', () => {
    const text = describeAddressSourceConflict(
      norm('Stampgatan 46'),
      norm('Godhemsgatan 13'),
    );
    expect(text).toMatch(/Stampgatan/);
    expect(text).toMatch(/Godhemsgatan/);
  });

  it('ger en läsbar svensk beskrivning för SAME_STREET_DIFFERENT_NUMBER', () => {
    const text = describeAddressSourceConflict(
      norm('Åbybergsgatan 47'),
      norm('Åbybergsgatan 49'),
    );
    expect(text).toMatch(/Åbybergsgatan/);
    expect(text).toMatch(/47/);
    expect(text).toMatch(/49/);
  });
});
