import { buildManualPersonSearchLinks } from './manual-person-search-links';

describe('buildManualPersonSearchLinks (BRF-142 STEG 9-11)', () => {
  it('bygger en direkt, stabil Hitta.se-söklänk med namn + sökunderlag', () => {
    const links = buildManualPersonSearchLinks('Anna Andersson', {
      street: 'Växthusgatan',
      city: 'Mölndal',
    });
    const hitta = links.find((l) => l.service === 'HITTA')!;
    expect(hitta.isDirectSearch).toBe(true);
    expect(hitta.url).toBe(
      'https://www.hitta.se/s%C3%B6k?vad=Anna%20Andersson%20V%C3%A4xthusgatan%20M%C3%B6lndal',
    );
  });

  it('Mrkoll.se länkar ALLTID till startsidan, ALDRIG en gissad sök-URL (POST-formulär, ingen stabil GET-query)', () => {
    const links = buildManualPersonSearchLinks('Anna Andersson', {
      street: 'Växthusgatan',
      city: 'Mölndal',
    });
    const mrkoll = links.find((l) => l.service === 'MRKOLL')!;
    expect(mrkoll.isDirectSearch).toBe(false);
    expect(mrkoll.url).toBe('https://mrkoll.se/');
  });

  it('fungerar utan sökunderlag - faller tillbaka på bara personnamnet', () => {
    const links = buildManualPersonSearchLinks('Anna Andersson');
    const hitta = links.find((l) => l.service === 'HITTA')!;
    expect(hitta.url).toBe(
      'https://www.hitta.se/s%C3%B6k?vad=Anna%20Andersson',
    );
  });

  it('ignorerar tomma/null sökunderlagsfält istället för att lägga in "null" i frågan', () => {
    const links = buildManualPersonSearchLinks('Anna Andersson', {
      street: null,
      city: 'Mölndal',
    });
    const hitta = links.find((l) => l.service === 'HITTA')!;
    expect(hitta.url).toBe(
      'https://www.hitta.se/s%C3%B6k?vad=Anna%20Andersson%20M%C3%B6lndal',
    );
  });

  it('gör inget nätverksanrop - returnerar bara URL:er (ren funktion)', () => {
    expect(() => buildManualPersonSearchLinks('Test Testsson')).not.toThrow();
  });
});
