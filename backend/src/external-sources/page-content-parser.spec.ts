import { parsePageContent, splitIntoSentences } from './page-content-parser';

describe('parsePageContent', () => {
  it('exkluderar nav/header/footer från blocks men INTE från pageText (kontaktinfo hamnar ofta i footer)', () => {
    const html = `
      <html><body>
        <nav><ul><li>Renovering</li><li>Parkering</li><li>Nycklar</li></ul></nav>
        <header><h1>Brf Exempel</h1></header>
        <main><p>Föreningen har garage för uthyrning till medlemmar.</p></main>
        <footer><p>Kontakt: info@brf-exempel.se, 031-123456</p></footer>
      </body></html>`;
    const result = parsePageContent(html, 'http://example.test');

    expect(result.pageText).toContain('info@brf-exempel.se');
    expect(result.pageText).toContain('Renovering');

    const blockTexts = result.blocks.map((b) => b.text);
    expect(blockTexts.some((t) => t.includes('garage'))).toBe(true);
    expect(blockTexts.some((t) => t.includes('Renovering'))).toBe(false);
    expect(blockTexts.some((t) => t.includes('Kontakt:'))).toBe(false); // footer exkluderad från blocks
  });

  it('parar ihop dt/dd som label/value', () => {
    const html =
      '<html><body><dl><dt>Förvaltare</dt><dd>Riksbyggen</dd></dl></body></html>';
    const result = parsePageContent(html, 'http://example.test');
    expect(result.blocks).toContainEqual(
      expect.objectContaining({ text: 'Riksbyggen', label: 'Förvaltare' }),
    );
  });

  it('parar ihop th/td som label/value', () => {
    const html =
      '<html><body><table><tr><th>Förvaltare</th><td>HSB</td></tr></table></body></html>';
    const result = parsePageContent(html, 'http://example.test');
    expect(result.blocks).toContainEqual(
      expect.objectContaining({ text: 'HSB', label: 'Förvaltare' }),
    );
  });

  it('bevarar radbrytningar (inkl. <br>) separat i `lines` utan att påverka `text`', () => {
    const html =
      '<html><body><li>Anna Andersson<br>Erik Eriksson</li></body></html>';
    const result = parsePageContent(html, 'http://example.test');
    const block = result.blocks.find((b) => b.text.includes('Anna'));
    expect(block?.lines).toEqual(['Anna Andersson', 'Erik Eriksson']);
  });

  it('samlar länktexter per block', () => {
    const html =
      '<html><body><li><a href="/a">Mona Skafsgaard</a><a href="/b">Jennie Andersson</a></li></body></html>';
    const result = parsePageContent(html, 'http://example.test');
    expect(result.blocks[0].linkTexts).toEqual([
      'Mona Skafsgaard',
      'Jennie Andersson',
    ]);
  });

  it('extraherar länkar med absoluta URL:er', () => {
    const html = '<html><body><a href="/stadgar.pdf">Stadgar</a></body></html>';
    const result = parsePageContent(html, 'http://example.test/sida/');
    expect(result.links).toEqual([
      { href: 'http://example.test/stadgar.pdf', text: 'Stadgar' },
    ]);
  });

  it('hämtar sidtitel', () => {
    const html =
      '<html><head><title>Brf Exempel</title></head><body></body></html>';
    const result = parsePageContent(html, 'http://example.test');
    expect(result.title).toBe('Brf Exempel');
  });
});

describe('splitIntoSentences', () => {
  it('delar text vid meningsslut', () => {
    expect(splitIntoSentences('Först mening. Andra meningen! Tredje?')).toEqual(
      ['Först mening.', 'Andra meningen!', 'Tredje?'],
    );
  });

  it('hanterar en enda mening utan avslutande skiljetecken', () => {
    expect(splitIntoSentences('Bara en text utan punkt')).toEqual([
      'Bara en text utan punkt',
    ]);
  });
});
