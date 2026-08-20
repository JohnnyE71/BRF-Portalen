import { normalizeUrlForCrawl } from './normalize-url';

describe('normalizeUrlForCrawl (BRF-020A DEL 4)', () => {
  it('tar bort fragment', () => {
    expect(
      normalizeUrlForCrawl(new URL('https://example.se/sida#sektion')),
    ).toBe('https://example.se/sida');
  });

  it('tar bort kända spårningsparametrar (utm_*, fbclid, gclid, ...)', () => {
    const result = normalizeUrlForCrawl(
      new URL(
        'https://example.se/sida?utm_source=nyhetsbrev&utm_medium=email&fbclid=abc123&gclid=xyz',
      ),
    );
    expect(result).toBe('https://example.se/sida');
  });

  it('behåller meningsfulla query-parametrar (inte bara tracking)', () => {
    const result = normalizeUrlForCrawl(
      new URL('https://example.se/sida?ar=2025'),
    );
    expect(result).toBe('https://example.se/sida?ar=2025');
  });

  it('sorterar query-parametrar deterministiskt', () => {
    const a = normalizeUrlForCrawl(new URL('https://example.se/sida?b=1&a=2'));
    const b = normalizeUrlForCrawl(new URL('https://example.se/sida?a=2&b=1'));
    expect(a).toBe(b);
  });

  it('normaliserar bort ett avslutande snedstreck (utom för roten)', () => {
    expect(normalizeUrlForCrawl(new URL('https://example.se/dokument/'))).toBe(
      'https://example.se/dokument',
    );
    expect(normalizeUrlForCrawl(new URL('https://example.se/'))).toBe(
      'https://example.se/',
    );
  });

  it('gör att två länkar som bara skiljer sig på fragment+tracking+trailing slash blir identiska', () => {
    const a = normalizeUrlForCrawl(
      new URL('https://example.se/dokument/?utm_source=x#top'),
    );
    const b = normalizeUrlForCrawl(new URL('https://example.se/dokument'));
    expect(a).toBe(b);
  });

  it('påverkar ALDRIG en genuint meningsfull query-parameter (t.ex. en kalenderarkivsida) - det skyddet är MAX_PAGES_TOTAL, inte denna funktion', () => {
    const month1 = normalizeUrlForCrawl(
      new URL('https://example.se/kalender?month=1'),
    );
    const month2 = normalizeUrlForCrawl(
      new URL('https://example.se/kalender?month=2'),
    );
    expect(month1).not.toBe(month2);
  });
});
