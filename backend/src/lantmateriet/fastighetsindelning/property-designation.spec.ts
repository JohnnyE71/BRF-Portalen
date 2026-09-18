import { parsePropertyDesignation } from './property-designation';

describe('BRF-124: parsePropertyDesignation()', () => {
  it('kolon-fri beteckning ⇒ block=null, enhet=talet (empiriskt: MÖLNDAL DALÉN 26)', () => {
    expect(parsePropertyDesignation('Dalén 26')).toEqual({
      trakt: 'DALÉN',
      block: null,
      enhet: 26,
    });
  });

  it('kolon-beteckning ⇒ block=strängen före kolon, enhet=heltal efter (empiriskt: GÖTEBORG JOHANNEBERG 16:1)', () => {
    expect(parsePropertyDesignation('Johanneberg 16:1')).toEqual({
      trakt: 'JOHANNEBERG',
      block: '16',
      enhet: 1,
    });
  });

  it('flerordig trakt bevaras hel (t.ex. "Inom Vallgraven")', () => {
    expect(parsePropertyDesignation('Inom Vallgraven 35:17')).toEqual({
      trakt: 'INOM VALLGRAVEN',
      block: '35',
      enhet: 17,
    });
  });

  it('ett redundant, upprepat kommunnamn strippas ENDAST när det anges explicit av anroparen', () => {
    expect(
      parsePropertyDesignation('Göteborg Tuve 10:120', 'Göteborg'),
    ).toEqual({
      trakt: 'TUVE',
      block: '10',
      enhet: 120,
    });
  });

  it('utan knownMunicipality lämnas ett eventuellt kommunliknande förstaord kvar i trakt (ingen gissning om var kommunen slutar)', () => {
    expect(parsePropertyDesignation('Göteborg Tuve 10:120')).toEqual({
      trakt: 'GÖTEBORG TUVE',
      block: '10',
      enhet: 120,
    });
  });

  it('knownMunicipality som INTE är ett prefix av texten lämnar texten helt orörd (ingen delvis/fuzzy strippning)', () => {
    expect(parsePropertyDesignation('Tuve 10:120', 'Mölndal')).toEqual({
      trakt: 'TUVE',
      block: '10',
      enhet: 120,
    });
  });

  it('en sträng utan avslutande tal ⇒ null (kastar aldrig)', () => {
    expect(parsePropertyDesignation('BRF Viiduren')).toBeNull();
    expect(parsePropertyDesignation('')).toBeNull();
  });

  it('lägger aldrig till ett block som inte fanns i källtexten', () => {
    const result = parsePropertyDesignation('Täckdiket 3');
    expect(result?.block).toBeNull();
    expect(result?.enhet).toBe(3);
  });
});
