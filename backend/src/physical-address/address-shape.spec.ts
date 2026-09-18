import {
  classifyAddressShape,
  normalizePhysicalAddress,
} from './address-shape';

const physical = {
  careOf: null,
  street: 'VÄXTHUSGATAN 20 B',
  postalCode: '431 60',
  postalCity: 'MÖLNDAL',
};

describe('BRF-117A address-shape: värdesform, inte källverifiering', () => {
  it('klassificerar gata + husnummer som PHYSICAL_ADDRESS', () => {
    expect(classifyAddressShape(physical)).toBe('PHYSICAL_ADDRESS');
    expect(classifyAddressShape({ ...physical, street: 'Helgas väg 15' })).toBe(
      'PHYSICAL_ADDRESS',
    );
  });
  it('avvisar box-, c/o- och förvaltaradresser oavsett ortsnamn', () => {
    expect(
      classifyAddressShape({ ...physical, street: 'NABO 18056, Box 843' }),
    ).toBe('BOX_ADDRESS');
    expect(
      classifyAddressShape({
        ...physical,
        street: 'Box 31060',
        careOf: 'c/o Riksbyggen',
      }),
    ).toBe('BOX_ADDRESS');
    expect(
      classifyAddressShape({ ...physical, careOf: 'c/o Förvaltaren AB' }),
    ).toBe('CARE_OF_ADDRESS');
    expect(
      classifyAddressShape({ ...physical, street: 'c/o Nabo, Storgatan 1' }),
    ).toBe('CARE_OF_ADDRESS');
    expect(
      classifyAddressShape({ ...physical, street: 'Kundnr 1036 FE 231' }),
    ).toBe('MANAGER_ADDRESS');
    expect(classifyAddressShape({ ...physical, street: 'FE 231' })).toBe(
      'MANAGER_ADDRESS',
    );
  });
  it('okänd/ofullständig form blir UNKNOWN respektive POSTAL_ADDRESS', () => {
    expect(classifyAddressShape({ ...physical, street: null })).toBe('UNKNOWN');
    expect(
      classifyAddressShape({ ...physical, street: 'UNIVERSUMSGATAN' }),
    ).toBe('UNKNOWN');
    expect(classifyAddressShape({ ...physical, street: 'NABO 18056' })).toBe(
      'UNKNOWN',
    );
    expect(classifyAddressShape({ ...physical, postalCode: null })).toBe(
      'POSTAL_ADDRESS',
    );
  });
  it('normaliserar whitespace, skiftläge, postnummer och "20B" ↔ "20 B" - men bevarar husnummer och suffix', () => {
    const a = normalizePhysicalAddress(physical)!;
    const b = normalizePhysicalAddress({
      ...physical,
      street: 'växthusgatan   20B',
      postalCode: '43160',
      postalCity: 'Mölndal',
    })!;
    expect(a.comparisonKey).toBe(b.comparisonKey);
    expect(a.display).toBe('Växthusgatan 20 B, 431 60 Mölndal');
    expect(a.houseNumber).toBe('20');
    expect(a.houseNumberSuffix).toBe('B');
    const noSuffix = normalizePhysicalAddress({
      ...physical,
      street: 'Växthusgatan 20',
    })!;
    expect(noSuffix.comparisonKey).not.toBe(a.comparisonKey);
    expect(
      normalizePhysicalAddress({
        ...physical,
        street: 'Storgatan 10 LGH 1001',
      })!.display,
    ).toBe('Storgatan 10, 431 60 Mölndal');
  });
  it('normalisering räddar aldrig en icke-fysisk form', () => {
    expect(
      normalizePhysicalAddress({ ...physical, street: 'Box 843' }),
    ).toBeNull();
    expect(
      normalizePhysicalAddress({ ...physical, careOf: 'c/o X' }),
    ).toBeNull();
    expect(
      normalizePhysicalAddress({ ...physical, postalCity: null }),
    ).toBeNull();
  });
});
