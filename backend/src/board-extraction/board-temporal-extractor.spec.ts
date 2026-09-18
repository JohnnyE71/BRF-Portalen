import {
  parseFlexibleDate,
  extractPositionalTemporalTail,
  extractProseTemporalInfo,
  mergeTemporalInfo,
} from './board-temporal-extractor';

describe('parseFlexibleDate', () => {
  it('normaliserar ISO-datum', () => {
    expect(parseFlexibleDate('2024-05-27')).toBe('2024-05-27');
  });

  it('accepterar ISO-datum med avslutande punkt', () => {
    expect(parseFlexibleDate('2024-05-27.')).toBe('2024-05-27');
  });

  it('normaliserar DD/M ÅÅÅÅ', () => {
    expect(parseFlexibleDate('27/5 2024')).toBe('2024-05-27');
  });

  it('normaliserar DD månad ÅÅÅÅ', () => {
    expect(parseFlexibleDate('27 maj 2024')).toBe('2024-05-27');
  });

  it('avvisar ett kalendermässigt ogiltigt datum (30 februari) - gissar aldrig', () => {
    expect(parseFlexibleDate('2024-02-30')).toBeNull();
  });

  it('avvisar ett bart årtal - "2024" blir ALDRIG 2024-01-01', () => {
    expect(parseFlexibleDate('2024')).toBeNull();
  });

  it('avvisar "månad ÅÅÅÅ" utan dag - "maj 2024" blir ALDRIG ett godtyckligt datum', () => {
    expect(parseFlexibleDate('maj 2024')).toBeNull();
  });

  it('avvisar ett okänt månadsnamn', () => {
    expect(parseFlexibleDate('27 xxxxx 2024')).toBeNull();
  });
});

describe('extractPositionalTemporalTail (BRF Dalen-mönstret: tabellrader utan rubrikberoende)', () => {
  it('ett datum + notering (Sebastian Mangelsen-mönstret)', () => {
    const text =
      'Sebastian Mangelsen Ordförande 2024-05-27 2026-01-12 avgått p.g.a. avflyttning Johnny Eskilsson Ledamot 2012-05-30';
    const roleEnd = text.indexOf('2024-05-27');
    const nextStart = text.indexOf('Johnny Eskilsson');
    const info = extractPositionalTemporalTail(text, roleEnd, nextStart);
    expect(info).toEqual({
      startDate: '2024-05-27',
      endDate: '2026-01-12',
      note: 'avgått p.g.a. avflyttning',
    });
  });

  it('endast startdatum, ingen notering (Johnny Eskilsson-mönstret)', () => {
    const text =
      'Johnny Eskilsson Ledamot 2012-05-30 Johan Axelsson Ledamot 2022-09-15';
    const roleEnd = text.indexOf('2012-05-30');
    const nextStart = text.indexOf('Johan Axelsson');
    const info = extractPositionalTemporalTail(text, roleEnd, nextStart);
    expect(info).toEqual({
      startDate: '2012-05-30',
      endDate: null,
      note: null,
    });
  });

  it('inget datum alls - hela svansen blir note, inget datum gissas', () => {
    const text =
      'Anna Andersson Ledamot Vald vid ordinarie stämma. Nästa person...';
    const roleEnd = text.indexOf('Vald');
    const nextStart = text.indexOf('Nästa person');
    const info = extractPositionalTemporalTail(text, roleEnd, nextStart);
    expect(info.startDate).toBeNull();
    expect(info.endDate).toBeNull();
    expect(info.note).toBe('Vald vid ordinarie stämma.');
  });

  it('ett kalendermässigt ogiltigt "datum" i svansen konsumeras inte som datum - texten bevaras i note', () => {
    const text = 'Person Ledamot 2024-02-30 konstig text';
    const roleEnd = text.indexOf('2024-02-30');
    const info = extractPositionalTemporalTail(text, roleEnd, text.length);
    expect(info.startDate).toBeNull();
    expect(info.note).toContain('2024-02-30');
  });

  it('tom svans ger null/null/null', () => {
    const text = 'Person Ledamot ';
    const info = extractPositionalTemporalTail(text, text.length, text.length);
    expect(info).toEqual({ startDate: null, endDate: null, note: null });
  });
});

describe('extractProseTemporalInfo (löptext, inget tabellberoende)', () => {
  it('"ledamot sedan DATUM" ger startDate', () => {
    const info = extractProseTemporalInfo(
      'Johnny Eskilsson, ledamot sedan 2012-05-30, har varit aktiv i styrelsen.',
      'Johnny Eskilsson',
    );
    expect(info.startDate).toBe('2012-05-30');
  });

  it('"avgick DATUM" (efter namnet) ger endDate', () => {
    const info = extractProseTemporalInfo(
      'Helena Koorp avgick 2025-12-12 på grund av avflyttning.',
      'Helena Koorp',
    );
    expect(info.endDate).toBe('2025-12-12');
  });

  it('"tillträdde DATUM" ger startDate', () => {
    const info = extractProseTemporalInfo(
      'Per Persson tillträdde som ledamot 2025-05-22.',
      'Per Persson',
    );
    expect(info.startDate).toBe('2025-05-22');
  });

  it('"vald vid årsstämman 2024" ger INGET datum - för osäkert för att koppla till en exakt dag', () => {
    const info = extractProseTemporalInfo(
      'Anna Andersson valdes vid årsstämman 2024.',
      'Anna Andersson',
    );
    expect(info.startDate).toBeNull();
    expect(info.endDate).toBeNull();
  });

  it('ett datum långt bort i texten (utanför fönstret) kopplas INTE till fel person', () => {
    const info = extractProseTemporalInfo(
      'Anna Andersson är ledamot. '.padEnd(200, ' ') +
        'Ett helt orelaterat datum 2030-01-01 nämns här.',
      'Anna Andersson',
    );
    expect(info.startDate).toBeNull();
    expect(info.endDate).toBeNull();
  });
});

describe('mergeTemporalInfo', () => {
  it('primary vinner fält för fält, fallback fyller bara i det som saknas', () => {
    const merged = mergeTemporalInfo(
      { startDate: '2024-05-27', endDate: null, note: null },
      { startDate: '1999-01-01', endDate: '2025-12-12', note: 'reserv' },
    );
    expect(merged).toEqual({
      startDate: '2024-05-27',
      endDate: '2025-12-12',
      note: 'reserv',
    });
  });
});
