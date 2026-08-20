import { countSharedAddresses } from './shared-address';

describe('countSharedAddresses', () => {
  it('BRF:er med exakt samma (gata, postnr) räknar varandra som "andra" delande', () => {
    const counts = countSharedAddresses([
      {
        brfId: 'a',
        correspondenceStreet: 'Gårdavägen 1',
        correspondencePostalCode: '412 50',
      },
      {
        brfId: 'b',
        correspondenceStreet: 'Gårdavägen 1',
        correspondencePostalCode: '41250',
      },
      {
        brfId: 'c',
        correspondenceStreet: 'Gårdavägen 1',
        correspondencePostalCode: '412 50',
      },
    ]);
    expect(counts.get('a')).toBe(2);
    expect(counts.get('b')).toBe(2);
    expect(counts.get('c')).toBe(2);
  });

  it('en unik adress ger 0 andra delande', () => {
    const counts = countSharedAddresses([
      {
        brfId: 'a',
        correspondenceStreet: 'Gårdavägen 1',
        correspondencePostalCode: '412 50',
      },
      {
        brfId: 'x',
        correspondenceStreet: 'Kungsgatan 5',
        correspondencePostalCode: '111 22',
      },
    ]);
    expect(counts.get('x')).toBe(0);
  });

  it('saknad gata eller postnr ger 0 (ingen nyckel kan byggas)', () => {
    const counts = countSharedAddresses([
      {
        brfId: 'a',
        correspondenceStreet: null,
        correspondencePostalCode: '412 50',
      },
      {
        brfId: 'b',
        correspondenceStreet: 'Gårdavägen 1',
        correspondencePostalCode: null,
      },
    ]);
    expect(counts.get('a')).toBe(0);
    expect(counts.get('b')).toBe(0);
  });

  it('normaliserar skiftläge och whitespace vid gruppering (endast för delnings-heuristiken)', () => {
    const counts = countSharedAddresses([
      {
        brfId: 'a',
        correspondenceStreet: '  Gårdavägen   1 ',
        correspondencePostalCode: '412 50',
      },
      {
        brfId: 'b',
        correspondenceStreet: 'gårdavägen 1',
        correspondencePostalCode: '41250',
      },
    ]);
    expect(counts.get('a')).toBe(1);
    expect(counts.get('b')).toBe(1);
  });

  it('olika gatuadresser med samma postnr grupperas INTE ihop', () => {
    const counts = countSharedAddresses([
      {
        brfId: 'a',
        correspondenceStreet: 'Gårdavägen 1',
        correspondencePostalCode: '412 50',
      },
      {
        brfId: 'b',
        correspondenceStreet: 'Kungsgatan 5',
        correspondencePostalCode: '412 50',
      },
    ]);
    expect(counts.get('a')).toBe(0);
    expect(counts.get('b')).toBe(0);
  });
});
