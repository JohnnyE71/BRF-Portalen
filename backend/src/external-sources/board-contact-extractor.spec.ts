import {
  extractBoardMembers,
  findBoardContactLinks,
  looksLikeName,
} from './board-contact-extractor';
import { parsePageContent } from './page-content-parser';

function extractFromHtml(html: string) {
  const { blocks } = parsePageContent(html, 'http://example.test');
  return extractBoardMembers(blocks);
}

describe('looksLikeName (namesplitting-validering, BRF-016 §3)', () => {
  it('accepterar vanliga tvåordsnamn', () => {
    expect(looksLikeName('Anna Andersson')).toBe(true);
  });

  it('accepterar treordsnamn', () => {
    expect(looksLikeName('Anna Maria Andersson')).toBe(true);
  });

  it('accepterar bindestrecksnamn', () => {
    expect(looksLikeName('Lars-Erik Johansson')).toBe(true);
  });

  it('accepterar namnpartiklar (von/af/de/la)', () => {
    expect(looksLikeName('Eva von Bahr')).toBe(true);
    expect(looksLikeName('Carl af Ugglas')).toBe(true);
    expect(looksLikeName('Maria de la Cruz')).toBe(true);
  });

  it('förkastar fyra "riktiga" ord utan avgränsare (den ursprungliga BRF-015-buggen)', () => {
    expect(looksLikeName('Mona Skafsgaard Jennie Andersson')).toBe(false);
  });

  it('förkastar enstaka ord', () => {
    expect(looksLikeName('Andersson')).toBe(false);
  });

  it('förkastar "BRF"-fraser som annars skulle klara ordräkningen (BRF-016-piloten mot allabrf.se: en kontaktmodals rubrik "Kontakta BRF Antennen")', () => {
    expect(looksLikeName('Kontakta BRF Antennen')).toBe(false);
    expect(looksLikeName('BRF Antennen')).toBe(false);
  });
});

describe('extractBoardMembers', () => {
  it('extraherar "Roll: Namn" och bevarar originaltextens rollord', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Anna Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('extraherar "Namn – Roll"', () => {
    const results = extractFromHtml(
      '<html><body><p>Erik Eriksson – Kassör</p></body></html>',
    );
    expect(results).toEqual([
      { name: 'Erik Eriksson', role: 'KASSOR', roleSourceText: 'Kassör' },
    ]);
  });

  it('skiljer vice ordförande från ordförande', () => {
    const results = extractFromHtml(
      '<html><body><p>Vice ordförande: Erik Eriksson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Erik Eriksson',
        role: 'VICE_ORDFORANDE',
        roleSourceText: 'Vice ordförande',
      },
    ]);
  });

  it('bevarar ett sammansatt originalrollord ("Styrelseordförande" -> ORDFORANDE)', () => {
    const results = extractFromHtml(
      '<html><body><p>Styrelseordförande: Anna Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Styrelseordförande',
      },
    ]);
  });

  it('extraherar label/value-struktur (dt/dd)', () => {
    const results = extractFromHtml(
      '<html><body><dl><dt>Sekreterare</dt><dd>Maria Svensson</dd></dl></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Maria Svensson',
        role: 'SEKRETERARE',
        roleSourceText: 'Sekreterare',
      },
    ]);
  });

  it('extraherar flera styrelsemedlemmar från en lista (rollrubrik + <li>-poster)', () => {
    const html = `<html><body>
      <p>Styrelse</p>
      <ul>
        <li>Anna Andersson - Ordförande</li>
        <li>Erik Eriksson - Kassör</li>
        <li>Maria Svensson - Sekreterare</li>
      </ul>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
      'Maria Svensson',
    ]);
  });

  it('ger ingen träff när en roll nämns utan ett namnliknande värde intill', () => {
    const results = extractFromHtml(
      '<html><body><p>Har du frågor kan du kontakta styrelsens ordförande via mejl.</p></body></html>',
    );
    expect(results).toEqual([]);
  });

  it('dubblettskyddar samma namn+roll inom samma sida', () => {
    const html = `<html><body>
      <p>Ordförande: Anna Andersson</p>
      <p>Kontakta vår ordförande Anna Andersson för frågor.</p>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(
      results.filter(
        (r) => r.name === 'Anna Andersson' && r.role === 'ORDFORANDE',
      ),
    ).toHaveLength(1);
  });

  // -------------------------------------------------------------------
  // BRF-016 §2/§28: flerpersonslistor - regressionstester för den
  // konkreta buggen från BRF-015 (Jaktens valberedning).
  // -------------------------------------------------------------------

  it('splittrar "Namn, Namn" (kommatecken) till två personer med samma roll', () => {
    const results = extractFromHtml(
      '<html><body><p>Valberedning: Mona Skafsgaard, Jennie Andersson</p></body></html>',
    );
    expect(results).toHaveLength(2);
    expect(results).toContainEqual({
      name: 'Mona Skafsgaard',
      role: 'VALBEREDNING',
      roleSourceText: 'Valberedning',
    });
    expect(results).toContainEqual({
      name: 'Jennie Andersson',
      role: 'VALBEREDNING',
      roleSourceText: 'Valberedning',
    });
  });

  it('splittrar "Namn och Namn"', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson och Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
    ]);
    expect(results.every((r) => r.role === 'LEDAMOT')).toBe(true);
  });

  it('splittrar "Namn & Namn"', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson &amp; Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Anna Andersson',
      'Erik Eriksson',
    ]);
  });

  it('splittrar "Namn; Namn" (semikolon)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson; Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
  });

  it('splittrar "Namn / Namn" (snedstreck)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ledamot: Anna Andersson / Erik Eriksson</p></body></html>',
    );
    expect(results).toHaveLength(2);
  });

  it('splittrar HTML-lista med tre personer under en rollrubrik', () => {
    const html = `<html><body>
      <p>Valberedning</p>
      <ul>
        <li>Anna Andersson</li>
        <li>Erik Eriksson</li>
        <li>Maria Svensson</li>
      </ul>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.role === 'VALBEREDNING')).toBe(true);
  });

  it('splittrar radbrytning (<br>) inom samma block till två personer', () => {
    const html =
      '<html><body><p>Valberedning: Mona Skafsgaard<br>Jennie Andersson</p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Jennie Andersson',
      'Mona Skafsgaard',
    ]);
  });

  it('splittrar radbrytning ÄVEN när samma block har ett efterföljande "E-post:"-fält på egen rad (BRF-016-piloten mot jakten.nu/kontakt/)', () => {
    // Verklig markup (förenklad) - ett enda <p> med "Valberedning:" följt av
    // två <br>-separerade namn OCH ett tredje fält (e-post) i SAMMA block.
    // Utan spärren i RAW_NAME_SEGMENT_SOURCE svalde den giriga namn-
    // capturen in "E-post"-ordet, vilket fick all-or-nothing-splitregeln
    // att förkasta BÅDA namnen (inte bara det tredje "fältet").
    const html =
      '<html><body><p><strong>Valberedning:<br></strong>Mona Skafsgaard<br>Jennie Andersson<strong><br>E-post: </strong><a href="mailto:valberedningen@jakten.nu">valberedningen@jakten.nu</a></p></body></html>';
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Jennie Andersson',
      'Mona Skafsgaard',
    ]);
    expect(results.every((r) => r.role === 'VALBEREDNING')).toBe(true);
  });

  it('splittrar flera länkar under samma roll (strukturell DOM-signal)', () => {
    const html = `<html><body>
      <p>Valberedning: <a href="/mona">Mona Skafsgaard</a> <a href="/jennie">Jennie Andersson</a></p>
    </body></html>`;
    const results = extractFromHtml(html);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.name).sort()).toEqual([
      'Jennie Andersson',
      'Mona Skafsgaard',
    ]);
  });

  // -------------------------------------------------------------------
  // Negativa fall - konservativ namesplitting får INTE dela legitima namn.
  // -------------------------------------------------------------------

  it('delar INTE "Mona Skafsgaard Jennie Andersson" utan avgränsare (ursprunglig BRF-015-bugg)', () => {
    const results = extractFromHtml(
      '<html><body><p>Valberedning: Mona Skafsgaard Jennie Andersson</p></body></html>',
    );
    expect(results).toEqual([]); // hellre inget fynd än ett felaktigt (ihopslaget ELLER felaktigt delat)
  });

  it('delar INTE "Anna Maria Andersson" (legitimt treordsnamn)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Anna Maria Andersson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Anna Maria Andersson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('delar INTE "Lars-Erik Johansson" (bindestrecksnamn)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Lars-Erik Johansson</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Lars-Erik Johansson',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('delar INTE "Eva von Bahr" (namnpartikel)', () => {
    const results = extractFromHtml(
      '<html><body><p>Ordförande: Eva von Bahr</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Eva von Bahr',
        role: 'ORDFORANDE',
        roleSourceText: 'Ordförande',
      },
    ]);
  });

  it('delar INTE "Carl af Ugglas" (namnpartikel)', () => {
    const results = extractFromHtml(
      '<html><body><p>Kassör: Carl af Ugglas</p></body></html>',
    );
    expect(results).toEqual([
      { name: 'Carl af Ugglas', role: 'KASSOR', roleSourceText: 'Kassör' },
    ]);
  });

  it('delar INTE "Maria de la Cruz" (två namnpartiklar)', () => {
    const results = extractFromHtml(
      '<html><body><p>Sekreterare: Maria de la Cruz</p></body></html>',
    );
    expect(results).toEqual([
      {
        name: 'Maria de la Cruz',
        role: 'SEKRETERARE',
        roleSourceText: 'Sekreterare',
      },
    ]);
  });

  it('extraherar INTE en kontaktmodals rubrik under en aktiv rollkontext (BRF-016-piloten mot allabrf.se: "Kontakta BRF Antennen" under "Suppleant")', () => {
    const html =
      '<html><body><p>Suppleant</p><h3>Kontakta BRF Antennen</h3></body></html>';
    const results = extractFromHtml(html);
    expect(results).toEqual([]);
  });
});

describe('findBoardContactLinks', () => {
  it('hittar interna länkar som matchar styrelse/kontakt-nyckelord', () => {
    const links = [
      { href: 'http://example.test/styrelsen', text: 'Styrelsen' },
      { href: 'http://example.test/kontakt', text: 'Kontakta oss' },
      { href: 'http://example.test/produkter', text: 'Produkter' },
      { href: 'http://annan-sajt.test/styrelse', text: 'Styrelse (extern)' },
    ];
    const result = findBoardContactLinks(links, 'example.test');
    expect(result.map((l) => l.href)).toEqual([
      'http://example.test/styrelsen',
      'http://example.test/kontakt',
    ]);
  });

  it('returnerar tom lista om inga matchande länkar finns', () => {
    const links = [{ href: 'http://example.test/nyheter', text: 'Nyheter' }];
    expect(findBoardContactLinks(links, 'example.test')).toEqual([]);
  });
});
