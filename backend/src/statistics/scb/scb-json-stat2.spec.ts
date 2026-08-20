import {
  JsonStat2Dataset,
  readJsonStat2Series,
  readJsonStat2Value,
  sumJsonStat2OverDimension,
} from './scb-json-stat2';

/**
 * BRF-020C DEL 23: rena tester, inget nätverk. Fixturerna nedan speglar
 * FORMEN på verkliga SCB-svar (verifierat live i BRF-020B/C) men med
 * påhittade siffror - motsvarar Region×Upplåtelseform×ContentsCode×Tid
 * (samma dimensionsordning/adressering som TAB824).
 */
function buildFixtureDataset(): JsonStat2Dataset {
  return {
    version: '2.0',
    class: 'dataset',
    label: 'Test',
    id: ['Region', 'Upplatelseform', 'ContentsCode', 'Tid'],
    size: [2, 2, 1, 2],
    dimension: {
      Region: {
        label: 'region',
        category: {
          index: { '1111': 0, '2222': 1 },
          label: { '1111': 'Alfastad', '2222': 'Betastad' },
        },
      },
      Upplatelseform: {
        label: 'upplåtelseform',
        category: {
          index: { '1': 0, '2': 1 },
          label: { '1': 'hyresrätt', '2': 'bostadsrätt' },
        },
      },
      ContentsCode: {
        label: 'innehåll',
        category: { index: { X1: 0 }, label: { X1: 'Antal' } },
      },
      Tid: {
        label: 'tid',
        category: {
          index: { '2024': 0, '2025': 1 },
          label: { '2024': '2024', '2025': '2025' },
        },
      },
    },
    // Ordning (rad-major, SISTA dimensionen snabbast): Region0/Upp0/Tid0,
    // Region0/Upp0/Tid1, Region0/Upp1/Tid0, Region0/Upp1/Tid1, Region1/Upp0/Tid0, ...
    value: [100, 110, 20, 22, 200, 210, 40, 44],
  };
}

describe('readJsonStat2Value', () => {
  it('läser rätt cell oavsett dimensionsordning i selektorn', () => {
    const dataset = buildFixtureDataset();
    expect(
      readJsonStat2Value(dataset, {
        Region: '1111',
        Upplatelseform: '2',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toBe(22);
    expect(
      readJsonStat2Value(dataset, {
        Tid: '2024',
        ContentsCode: 'X1',
        Upplatelseform: '1',
        Region: '2222',
      }),
    ).toBe(200);
  });

  it('kastar tydligt om en dimension saknas i selektorn (gissar aldrig)', () => {
    const dataset = buildFixtureDataset();
    expect(() =>
      readJsonStat2Value(dataset, {
        Region: '1111',
        Upplatelseform: '2',
        ContentsCode: 'X1',
      }),
    ).toThrow(/Tid/);
  });

  it('kastar tydligt om en kod inte finns i dimensionen', () => {
    const dataset = buildFixtureDataset();
    expect(() =>
      readJsonStat2Value(dataset, {
        Region: '9999',
        Upplatelseform: '2',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toThrow(/9999/);
  });

  it('returnerar null för en cell som faktiskt är null i svaret (uppgift saknas)', () => {
    const dataset = buildFixtureDataset();
    dataset.value[1] = null;
    expect(
      readJsonStat2Value(dataset, {
        Region: '1111',
        Upplatelseform: '1',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toBeNull();
  });
});

describe('readJsonStat2Series', () => {
  it('itererar en hel dimension (t.ex. Tid) utan att hårdkoda vilka koder som finns', () => {
    const dataset = buildFixtureDataset();
    const series = readJsonStat2Series(dataset, 'Tid', {
      Region: '2222',
      Upplatelseform: '2',
      ContentsCode: 'X1',
    });
    expect(series).toEqual([
      { code: '2024', label: '2024', value: 40 },
      { code: '2025', label: '2025', value: 44 },
    ]);
  });

  it('kastar tydligt om seriedimensionen inte finns i datasetet', () => {
    const dataset = buildFixtureDataset();
    expect(() =>
      readJsonStat2Series(dataset, 'Byggnadsperiod', {
        Region: '1111',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toThrow(/Byggnadsperiod/);
  });
});

describe('sumJsonStat2OverDimension', () => {
  it('summerar över samtliga kategorier i en given dimension', () => {
    const dataset = buildFixtureDataset();
    // Alfastad, 2025: hyresrätt(110) + bostadsrätt(22) = 132.
    expect(
      sumJsonStat2OverDimension(dataset, 'Upplatelseform', {
        Region: '1111',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toBe(132);
  });

  it('hoppar över null-celler istället för att låta hela summan bli null', () => {
    const dataset = buildFixtureDataset();
    dataset.value[1] = null; // Alfastad/hyresrätt/2025 -> null
    expect(
      sumJsonStat2OverDimension(dataset, 'Upplatelseform', {
        Region: '1111',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toBe(22); // bara bostadsrätt-delen kvar
  });

  it('kastar tydligt om dimensionen inte finns', () => {
    const dataset = buildFixtureDataset();
    expect(() =>
      sumJsonStat2OverDimension(dataset, 'Hustyp', {
        Region: '1111',
        ContentsCode: 'X1',
        Tid: '2025',
      }),
    ).toThrow(/Hustyp/);
  });
});
